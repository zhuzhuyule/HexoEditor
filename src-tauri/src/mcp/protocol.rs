use serde::Serialize;
use serde_json::{json, Value};

use crate::error::AppError;
use crate::mcp::tools::{self, McpServerConfig};

pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2024-11-05"];
pub const DEFAULT_PROTOCOL_VERSION: &str = "2025-03-26";

pub const JSONRPC_PARSE_ERROR: i64 = -32700;
pub const JSONRPC_INVALID_REQUEST: i64 = -32600;
pub const JSONRPC_METHOD_NOT_FOUND: i64 = -32601;
pub const JSONRPC_INVALID_PARAMS: i64 = -32602;
pub const JSONRPC_RESOURCE_NOT_FOUND: i64 = -32002;

#[derive(Debug, Clone, Serialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: Value, code: i64, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
                data: None,
            }),
        }
    }
}

pub fn handle_json_line(line: &str, config: &McpServerConfig) -> Option<JsonRpcResponse> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    let raw: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(e) => {
            return Some(JsonRpcResponse::err(
                Value::Null,
                JSONRPC_PARSE_ERROR,
                format!("Parse error: {}", e),
            ));
        }
    };

    handle_json_value(raw, config)
}

pub fn handle_json_value(raw: Value, config: &McpServerConfig) -> Option<JsonRpcResponse> {
    let Some(obj) = raw.as_object() else {
        return Some(JsonRpcResponse::err(
            Value::Null,
            JSONRPC_INVALID_REQUEST,
            "Invalid Request: expected JSON object",
        ));
    };

    let id_opt = obj.get("id").cloned();

    let jsonrpc = obj.get("jsonrpc").and_then(Value::as_str);
    if jsonrpc != Some("2.0") {
        return Some(JsonRpcResponse::err(
            id_opt.unwrap_or(Value::Null),
            JSONRPC_INVALID_REQUEST,
            "Invalid Request: jsonrpc must be \"2.0\"",
        ));
    }

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Some(JsonRpcResponse::err(
            id_opt.unwrap_or(Value::Null),
            JSONRPC_INVALID_REQUEST,
            "Invalid Request: missing string `method`",
        ));
    };

    let params = obj.get("params").cloned().unwrap_or(Value::Null);

    // Notifications do not have an `id` member and MUST NOT receive a response.
    let Some(id) = id_opt else {
        match method {
            "notifications/initialized" | "initialized" | "notifications/cancelled" => {}
            other if other.starts_with("notifications/") => {}
            other => {
                eprintln!("[hexo-editor-mcp] Ignoring unknown notification: {}", other);
            }
        }
        return None;
    };

    let response = match method {
        "initialize" => handle_initialize(id, params),
        "ping" => JsonRpcResponse::ok(id, json!({})),
        "tools/list" => JsonRpcResponse::ok(
            id,
            json!({
                "tools": tools::list_tools(),
            }),
        ),
        "tools/call" => handle_tools_call(id, params, config),
        "resources/list" => JsonRpcResponse::ok(
            id,
            json!({
                "resources": tools::list_resources(),
            }),
        ),
        "resources/read" => handle_resources_read(id, params, config),
        _ => JsonRpcResponse::err(
            id,
            JSONRPC_METHOD_NOT_FOUND,
            format!("Method not found: {}", method),
        ),
    };

    Some(response)
}

fn negotiate_protocol_version(requested: Option<&str>) -> &'static str {
    if let Some(req) = requested {
        for supported in SUPPORTED_PROTOCOL_VERSIONS {
            if *supported == req {
                return supported;
            }
        }
    }
    DEFAULT_PROTOCOL_VERSION
}

fn handle_initialize(id: Value, params: Value) -> JsonRpcResponse {
    let requested_version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .map(str::trim);
    let negotiated = negotiate_protocol_version(requested_version);

    JsonRpcResponse::ok(
        id,
        json!({
            "protocolVersion": negotiated,
            "capabilities": {
                "tools": {
                    "listChanged": false
                },
                "resources": {
                    "subscribe": false,
                    "listChanged": false
                }
            },
            "serverInfo": {
                "name": "hexo-editor",
                "version": env!("CARGO_PKG_VERSION")
            }
        }),
    )
}

fn handle_tools_call(id: Value, params: Value, config: &McpServerConfig) -> JsonRpcResponse {
    let Some(params_obj) = params.as_object() else {
        return JsonRpcResponse::err(
            id,
            JSONRPC_INVALID_PARAMS,
            "Invalid params: expected object with `name`",
        );
    };
    let Some(name) = params_obj.get("name").and_then(Value::as_str) else {
        return JsonRpcResponse::err(
            id,
            JSONRPC_INVALID_PARAMS,
            "Invalid params: missing tool `name`",
        );
    };

    if !tools::is_known_tool(name) {
        return JsonRpcResponse::err(
            id,
            JSONRPC_INVALID_PARAMS,
            format!("Unknown tool: {}", name),
        );
    }

    let arguments = params_obj
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let call_result = tools::call_tool(name, arguments, config);
    let result_val = serde_json::to_value(call_result).unwrap_or_else(|_| json!({}));
    JsonRpcResponse::ok(id, result_val)
}

fn handle_resources_read(id: Value, params: Value, config: &McpServerConfig) -> JsonRpcResponse {
    let Some(uri) = params.get("uri").and_then(Value::as_str) else {
        return JsonRpcResponse::err(
            id,
            JSONRPC_INVALID_PARAMS,
            "Invalid params: missing resource `uri`",
        );
    };

    match tools::read_resource(uri, config) {
        Ok(item) => JsonRpcResponse::ok(
            id,
            json!({
                "contents": [item],
            }),
        ),
        Err(AppError::NotFound(msg)) => JsonRpcResponse::err(id, JSONRPC_RESOURCE_NOT_FOUND, msg),
        Err(err) => JsonRpcResponse::err(id, JSONRPC_INVALID_PARAMS, err.to_string()),
    }
}
