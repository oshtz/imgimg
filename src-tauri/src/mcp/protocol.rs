//! JSON-RPC handling for the Model Context Protocol, independent of the
//! transport and of the app, so it can be tested on its own.

use futures::future::BoxFuture;
use serde_json::{json, Value};

/// Protocol revisions this server speaks, newest first.
pub const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

pub const PARSE_ERROR: i64 = -32700;
pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;

/// Why a tool call did not produce a result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolError {
    /// The arguments were wrong; the caller can fix them and retry.
    InvalidArgs(String),
    /// The tool ran and failed.
    Failed(String),
}

/// The thing that actually runs tools. The app implements it; tests fake it.
pub trait ToolBackend: Send + Sync {
    fn call_tool<'a>(
        &'a self,
        name: &'a str,
        args: Value,
    ) -> BoxFuture<'a, Result<Value, ToolError>>;
}

pub const TOOL_NAMES: [&str; 4] = [
    "list_models",
    "generate",
    "get_generation",
    "search_library",
];

/// The tools offered to clients, with JSON Schemas for their arguments.
pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_models",
            "description": "List the models (workflows) imgimg can generate with. Use an id from this list as workflow_id when calling generate.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "generate",
            "description": "Generate an image, video or audio clip in imgimg. The result is saved to the user's library. This uses the user's own provider accounts and may cost them money, so generate only what was asked for.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "What to generate." },
                    "workflow_id": { "type": "string", "description": "A model id from list_models." },
                    "model": { "type": "string", "description": "Provider model name, for workflows that let you pick one (dynamicModel: true in list_models), e.g. \"black-forest-labs/flux-schnell\"." },
                    "aspect_ratio": { "type": "string", "description": "For example \"1:1\", \"16:9\" or \"9:16\"." },
                    "count": { "type": "integer", "minimum": 1, "maximum": 4, "description": "How many results. Default 1." },
                    "reference_generation_id": { "type": "string", "description": "Use the image from an earlier generation as the input image (for edit and image-to-video models)." },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": 600, "description": "Wait up to this long for the result before returning. Default 0: return at once; poll with get_generation." }
                },
                "required": ["prompt", "workflow_id"],
                "additionalProperties": false
            }
        },
        {
            "name": "get_generation",
            "description": "Get the status of a generation and, once it has succeeded, the paths of its files on this computer.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "The generation id returned by generate." },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": 600, "description": "Wait up to this long for it to finish. Default 0." }
                },
                "required": ["id"],
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "search_library",
            "description": "Search the user's imgimg library of past generations, newest first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Words to look for in prompts." },
                    "tag": { "type": "string" },
                    "favorites_only": { "type": "boolean" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Default 10." }
                },
                "additionalProperties": false
            },
            "annotations": { "readOnlyHint": true }
        }
    ])
}

pub fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn result_response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// The revision to speak: the client's if we know it, otherwise our newest.
pub fn negotiate_version(requested: Option<&str>) -> &'static str {
    requested
        .and_then(|version| PROTOCOL_VERSIONS.iter().find(|known| **known == version))
        .copied()
        .unwrap_or(PROTOCOL_VERSIONS[0])
}

fn tool_result(outcome: Result<Value, ToolError>) -> Value {
    match outcome {
        Ok(value) => {
            let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
            let mut result =
                json!({ "content": [{ "type": "text", "text": text }], "isError": false });
            // Structured content must be an object.
            if value.is_object() {
                result["structuredContent"] = value;
            }
            result
        }
        Err(ToolError::InvalidArgs(message)) | Err(ToolError::Failed(message)) => {
            json!({ "content": [{ "type": "text", "text": message }], "isError": true })
        }
    }
}

/// Handle one JSON-RPC message. Returns `None` when no reply is due
/// (notifications, and replies the client sends to us).
pub async fn handle_message(backend: &dyn ToolBackend, message: Value) -> Option<Value> {
    let Some(object) = message.as_object() else {
        return Some(error_response(
            Value::Null,
            INVALID_REQUEST,
            "Expected a JSON-RPC request object",
        ));
    };
    let id = object.get("id").cloned();
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        // A response to something we never asked: nothing to say.
        if object.contains_key("result") || object.contains_key("error") {
            return None;
        }
        return Some(error_response(
            id.unwrap_or(Value::Null),
            INVALID_REQUEST,
            "Missing method",
        ));
    };
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(error_response(
            id.unwrap_or(Value::Null),
            INVALID_REQUEST,
            "jsonrpc must be \"2.0\"",
        ));
    }
    // Notifications get no reply, whatever they are.
    let id = match id {
        Some(Value::Null) | None => return None,
        Some(id) if id.is_string() || id.is_number() => id,
        Some(_) => {
            return Some(error_response(
                Value::Null,
                INVALID_REQUEST,
                "id must be a string or a number",
            ))
        }
    };
    let params = object.get("params").cloned().unwrap_or(Value::Null);

    Some(match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str);
            result_response(
                id,
                json!({
                    "protocolVersion": negotiate_version(requested),
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "imgimg", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "imgimg generates images, video and audio on the user's computer with their own provider accounts. Call list_models first, then generate. Generating may cost the user money."
                }),
            )
        }
        "ping" => result_response(id, json!({})),
        "tools/list" => result_response(id, json!({ "tools": tool_definitions() })),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(error_response(id, INVALID_PARAMS, "Missing tool name"));
            };
            if !TOOL_NAMES.contains(&name) {
                return Some(error_response(
                    id,
                    INVALID_PARAMS,
                    &format!("Unknown tool: {name}"),
                ));
            }
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(args) if args.is_object() => args.clone(),
                Some(_) => {
                    return Some(error_response(
                        id,
                        INVALID_PARAMS,
                        "arguments must be an object",
                    ))
                }
            };
            result_response(id, tool_result(backend.call_tool(name, args).await))
        }
        other => error_response(id, METHOD_NOT_FOUND, &format!("Method not found: {other}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct FakeBackend {
        calls: Mutex<Vec<(String, Value)>>,
    }

    impl ToolBackend for FakeBackend {
        fn call_tool<'a>(
            &'a self,
            name: &'a str,
            args: Value,
        ) -> BoxFuture<'a, Result<Value, ToolError>> {
            Box::pin(async move {
                self.calls
                    .lock()
                    .unwrap()
                    .push((name.to_string(), args.clone()));
                match name {
                    "generate" if args.get("prompt").is_none() => {
                        Err(ToolError::InvalidArgs("prompt is required".into()))
                    }
                    "get_generation" => Err(ToolError::Failed("No such generation".into())),
                    "list_models" => Ok(json!({ "models": [] })),
                    _ => Ok(json!({ "id": "gen_1" })),
                }
            })
        }
    }

    async fn send(message: Value) -> Option<Value> {
        handle_message(&FakeBackend::default(), message).await
    }

    #[tokio::test]
    async fn initialize_negotiates_the_protocol_version() {
        let reply = send(json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }
        }))
        .await
        .unwrap();
        assert_eq!(reply["id"], 1);
        assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(reply["result"]["serverInfo"]["name"], "imgimg");
        assert!(reply["result"]["capabilities"]["tools"].is_object());

        let unknown = send(json!({
            "jsonrpc": "2.0", "id": "a", "method": "initialize",
            "params": { "protocolVersion": "1999-01-01" }
        }))
        .await
        .unwrap();
        assert_eq!(unknown["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);
        assert_eq!(unknown["id"], "a");
    }

    #[tokio::test]
    async fn notifications_and_stray_responses_get_no_reply() {
        assert!(
            send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
                .await
                .is_none()
        );
        assert!(send(json!({ "jsonrpc": "2.0", "id": 4, "result": {} }))
            .await
            .is_none());
        // Even an unknown notification is silent.
        assert!(send(json!({ "jsonrpc": "2.0", "method": "nope" }))
            .await
            .is_none());
    }

    #[tokio::test]
    async fn lists_every_tool_with_a_schema() {
        let reply = send(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
            .await
            .unwrap();
        let tools = reply["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, TOOL_NAMES);
        for tool in tools {
            assert_eq!(tool["inputSchema"]["type"], "object");
            assert!(!tool["description"].as_str().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn calls_a_tool_and_wraps_the_result() {
        let backend = FakeBackend::default();
        let reply = handle_message(
            &backend,
            json!({
                "jsonrpc": "2.0", "id": 3, "method": "tools/call",
                "params": { "name": "generate", "arguments": { "prompt": "a cat", "workflow_id": "w" } }
            }),
        )
        .await
        .unwrap();
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(reply["result"]["structuredContent"]["id"], "gen_1");
        assert!(reply["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("gen_1"));
        let calls = backend.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "generate");
        assert_eq!(calls[0].1["prompt"], "a cat");
    }

    #[tokio::test]
    async fn tool_failures_are_results_not_protocol_errors() {
        let invalid = send(json!({
            "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": { "name": "generate", "arguments": {} }
        }))
        .await
        .unwrap();
        assert_eq!(invalid["result"]["isError"], true);
        assert_eq!(
            invalid["result"]["content"][0]["text"],
            "prompt is required"
        );
        assert!(invalid.get("error").is_none());

        let failed = send(json!({
            "jsonrpc": "2.0", "id": 6, "method": "tools/call",
            "params": { "name": "get_generation", "arguments": { "id": "x" } }
        }))
        .await
        .unwrap();
        assert_eq!(failed["result"]["isError"], true);
    }

    #[tokio::test]
    async fn missing_arguments_default_to_an_empty_object() {
        let backend = FakeBackend::default();
        let reply = handle_message(
            &backend,
            json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": "list_models" } }),
        )
        .await
        .unwrap();
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(backend.calls.lock().unwrap()[0].1, json!({}));
    }

    #[tokio::test]
    async fn rejects_malformed_requests() {
        let unknown_tool = send(json!({
            "jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": { "name": "rm_rf" }
        }))
        .await
        .unwrap();
        assert_eq!(unknown_tool["error"]["code"], INVALID_PARAMS);

        let bad_args = send(json!({
            "jsonrpc": "2.0", "id": 9, "method": "tools/call",
            "params": { "name": "generate", "arguments": "prompt" }
        }))
        .await
        .unwrap();
        assert_eq!(bad_args["error"]["code"], INVALID_PARAMS);

        let no_name = send(json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/call" }))
            .await
            .unwrap();
        assert_eq!(no_name["error"]["code"], INVALID_PARAMS);

        let unknown_method =
            send(json!({ "jsonrpc": "2.0", "id": 11, "method": "resources/list" }))
                .await
                .unwrap();
        assert_eq!(unknown_method["error"]["code"], METHOD_NOT_FOUND);

        let wrong_version = send(json!({ "jsonrpc": "1.0", "id": 12, "method": "ping" }))
            .await
            .unwrap();
        assert_eq!(wrong_version["error"]["code"], INVALID_REQUEST);

        let not_object = send(json!([1, 2])).await.unwrap();
        assert_eq!(not_object["error"]["code"], INVALID_REQUEST);

        let bad_id = send(json!({ "jsonrpc": "2.0", "id": {}, "method": "ping" }))
            .await
            .unwrap();
        assert_eq!(bad_id["error"]["code"], INVALID_REQUEST);

        let no_method = send(json!({ "jsonrpc": "2.0", "id": 13 })).await.unwrap();
        assert_eq!(no_method["error"]["code"], INVALID_REQUEST);
    }

    #[tokio::test]
    async fn ping_answers_with_an_empty_result() {
        let reply = send(json!({ "jsonrpc": "2.0", "id": 14, "method": "ping" }))
            .await
            .unwrap();
        assert_eq!(reply["result"], json!({}));
    }
}
