package flowengine_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"wx_channel/pkg/flowengine"
	"wx_channel/pkg/flowengine/engine"
	"wx_channel/pkg/flowengine/nodes"
)

func TestCivitaiCreatorSync(t *testing.T) {
	for _, test_case := range []struct {
		name             string
		scope            string
		repeated_cursor  bool
		bad_detail       bool
		download_failure bool
		race_skip        bool
	}{
		{name: "image posts across empty and duplicate pages", scope: "images"},
		{name: "latest model version previews", scope: "models"},
		{name: "repeated cursor fails", scope: "images", repeated_cursor: true},
		{name: "wrong detail fails", scope: "images", bad_detail: true},
		{name: "download failure propagates", scope: "images", download_failure: true},
		{name: "concurrent task creation skips", scope: "images", race_skip: true},
	} {
		t.Run(test_case.name, func(t *testing.T) {
			raw, err := os.ReadFile("../../docs/examples/pipelines/01_civitai_creator_image_sync.json")
			if err != nil {
				t.Fatal(err)
			}
			var definition engine.FlowDefinition
			if err := json.Unmarshal(raw, &definition); err != nil {
				t.Fatal(err)
			}
			if err := nodes.ValidateFlowScopes(definition); err != nil {
				t.Fatal(err)
			}
			validate := definition.Nodes["validate"]
			validate.ConfigValues = map[string]any{"username": "https://civitai.com/user/Example/images", "scope": test_case.scope, "nsfw": false}
			definition.Nodes["validate"] = validate
			flow_engine := flowengine.NewWorkflowEngine()
			prefix, path := "post:", "posts/"
			if test_case.scope == "models" {
				prefix, path = "version:", "models/10?modelVersionId="
			}
			post := func(id string) map[string]any {
				return map[string]any{"id": "civitai:" + prefix + id, "external_id": prefix + id, "platform_id": "civitai", "type": "album", "source_url": "https://civitai.com/" + path + id}
			}
			pages := [][]map[string]any{{post("3"), post("8")}, {}, {post("8"), post("9")}}
			cursors := []string{"next+==", "last", ""}
			if test_case.repeated_cursor {
				cursors[1] = cursors[0]
			}
			list_requests := 0
			var downloaded []string
			for node_type, fetch := range map[string]func(map[string]any) (any, error){
				"CivitaiFetchListNode": func(config map[string]any) (any, error) {
					page_index := list_requests
					list_requests++
					if page_index >= len(pages) {
						return nil, fmt.Errorf("unexpected page")
					}
					cursor := ""
					if page_index > 0 {
						cursor = cursors[page_index-1]
					}
					if config["profile"] != "https://civitai.com/user/Example?nsfw=false" || config["scope"] != test_case.scope || config["page"] != cursor {
						return nil, fmt.Errorf("wrong list arguments: %v", config)
					}
					return map[string]any{"platform": "civitai", "scope": test_case.scope, "list": pages[page_index], "next_marker": cursors[page_index]}, nil
				},
				"CivitaiFetchDetailNode": func(config map[string]any) (any, error) {
					address := config["url"].(string)
					id := strings.TrimPrefix(address, "https://civitai.com/"+path)
					if id == "3" {
						return nil, fmt.Errorf("existing item fetched")
					}
					content_id := "civitai:" + prefix + id
					if test_case.bad_detail {
						content_id = "civitai:post:999"
					}
					return map[string]any{"platform": "civitai", "content": map[string]any{"id": content_id},
						"result": map[string]any{"external_id": prefix + id, "images": []any{map[string]any{"id": "full", "url": "https://image.civitai.com/example/original=true/full.jpeg"}}}}, nil
				},
			} {
				node_type, fetch := node_type, fetch
				flow_engine.RegisterNode(node_type, func(config map[string]any) engine.Node {
					return &stub_instagram_sync_node{id: config["id"].(string), node_type: node_type, config: config, fetch: fetch}
				})
			}
			flowengine.RegisterServiceNode(flow_engine, func(_ context.Context, tool string, arguments map[string]any) (any, error) {
				switch tool {
				case "check_download_task_contents":
					raw_ids, _ := json.Marshal(arguments["content_ids"])
					var ids []string
					if err := json.Unmarshal(raw_ids, &ids); err != nil {
						return nil, err
					}
					checks := []any{}
					for _, id := range ids {
						count := 0
						if id == "civitai:"+prefix+"3" {
							count = 1
						}
						checks = append(checks, map[string]any{"content_id": id, "exists": count > 0, "task_count": count})
					}
					return map[string]any{"list": checks, "total": len(ids)}, nil
				case "create_download_task":
					if test_case.download_failure {
						return nil, fmt.Errorf("download failed")
					}
					if arguments["platform"] != "civitai" || arguments["build_from_fetch"] != true {
						return nil, fmt.Errorf("wrong download arguments")
					}
					content, _ := arguments["content"].(map[string]any)
					if images, _ := content["images"].([]any); len(images) != 1 {
						return nil, fmt.Errorf("lost full gallery")
					}
					downloaded = append(downloaded, content["external_id"].(string))
					return map[string]any{"created": !test_case.race_skip, "skipped": test_case.race_skip}, nil
				default:
					return nil, fmt.Errorf("unexpected tool: %s", tool)
				}
			})
			fetch_context, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_, err = flow_engine.StartFlowWithOptions(definition.ID, nil, engine.StartFlowOptions{Definition: &definition, Context: fetch_context, ValidateSchemas: true})
			if test_case.bad_detail || test_case.repeated_cursor || test_case.download_failure {
				if err == nil {
					t.Fatal("expected workflow failure")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if list_requests != 3 || !reflect.DeepEqual(downloaded, []string{prefix + "8", prefix + "9"}) {
				t.Fatalf("list requests=%d downloads=%v", list_requests, downloaded)
			}
		})
	}
}
