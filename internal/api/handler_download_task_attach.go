package api

import (
	"github.com/gin-gonic/gin"
	result "wx_channel/internal/apiresult"
	"wx_channel/internal/services"
)

func (c *APIClient) handle_attach_download_task_file(ctx *gin.Context) {
	var body services.AttachDownloadTaskFileBody
	if err := ctx.ShouldBindJSON(&body); err != nil {
		result.Err(ctx, 400, "不合法的请求参数: "+err.Error())
		return
	}
	attached, err := c.service_download_task.AttachFile(ctx.Request.Context(), body)
	if err != nil {
		result.Err(ctx, 400, err.Error())
		return
	}
	if c.download_task_broadcaster != nil {
		c.download_task_broadcaster.broadcast_download_task_upsert([]int{attached.TaskID})
	}
	result.Ok(ctx, attached)
}
