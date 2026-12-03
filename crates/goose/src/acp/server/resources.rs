use super::*;

impl AcpConnection {
    pub(super) async fn app_session_tools(
        &self,
        session_id: &str,
    ) -> Result<(crate::agents::tool_snapshot::ToolSnapshot, bool), agent_client_protocol::Error>
    {
        let resource_only = self.resource_sessions.lock().await.contains(session_id);
        let tools = if resource_only {
            self.services.resource_session_tools(session_id).await
        } else {
            self.services.current_tools(session_id).await
        }
        .internal_err()?;
        Ok((tools, resource_only))
    }

    pub(super) async fn on_read_resource(
        &self,
        req: ReadResourceRequest,
    ) -> Result<ReadResourceResponse, agent_client_protocol::Error> {
        let session_id = &req.session_id;
        self.open_session(&req.session_id).await?;
        let cancel_token = CancellationToken::new();
        let (tools, _) = self.app_session_tools(session_id).await?;
        let result = tools
            .read_resource(&req.uri, &req.extension_name, cancel_token)
            .await
            .internal_err()?;
        let result_json = serde_json::to_value(&result).internal_err()?;
        Ok(ReadResourceResponse {
            result: result_json,
        })
    }
}
