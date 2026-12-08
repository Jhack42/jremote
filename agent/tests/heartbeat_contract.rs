use jremote_agent::{
    api::{ApiClient, ApiError},
    config::AgentConfig,
    error::AgentError,
    heartbeat::HeartbeatStatus,
};
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_json, header, method, path},
};

const TEST_TOKEN: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

#[tokio::test]
async fn sends_the_verified_quarkus_heartbeat_contract() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/jremote/agent/heartbeat"))
        .and(header("authorization", format!("Bearer {TEST_TOKEN}")))
        .and(body_json(json!({ "status": "ONLINE" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "success": true,
            "devicePublicId": "f991ba5e-2a56-4ca7-bc52-bf4ea769c756",
            "status": "ONLINE",
            "lastSeenAt": "2026-12-04T20:00:00Z"
        })))
        .expect(1)
        .mount(&server)
        .await;

    let config = AgentConfig::new(&server.uri()).unwrap();
    let client = ApiClient::new(&config).unwrap();
    client
        .heartbeat(TEST_TOKEN, HeartbeatStatus::Online)
        .await
        .unwrap();
}

#[tokio::test]
async fn stops_on_rejected_agent_credentials_without_retrying() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/jremote/agent/heartbeat"))
        .respond_with(ResponseTemplate::new(401))
        .expect(1)
        .mount(&server)
        .await;

    let config = AgentConfig::new(&server.uri()).unwrap();
    let client = ApiClient::new(&config).unwrap();
    let error = client
        .heartbeat(TEST_TOKEN, HeartbeatStatus::Online)
        .await
        .unwrap_err();

    assert!(matches!(
        error,
        AgentError::Api(ApiError::CredentialRejected(401))
    ));
}

#[tokio::test]
async fn serializes_busy_when_the_agent_is_working() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/jremote/agent/heartbeat"))
        .and(body_json(json!({ "status": "BUSY" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "success": true,
            "devicePublicId": "f991ba5e-2a56-4ca7-bc52-bf4ea769c756",
            "status": "BUSY",
            "lastSeenAt": "2026-12-04T20:00:00Z"
        })))
        .expect(1)
        .mount(&server)
        .await;

    let config = AgentConfig::new(&server.uri()).unwrap();
    let client = ApiClient::new(&config).unwrap();
    client
        .heartbeat(TEST_TOKEN, HeartbeatStatus::Busy)
        .await
        .unwrap();
}

#[tokio::test]
async fn serializes_offline_when_remote_access_is_revoked() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/jremote/agent/heartbeat"))
        .and(body_json(json!({ "status": "OFFLINE" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "success": true,
            "devicePublicId": "f991ba5e-2a56-4ca7-bc52-bf4ea769c756",
            "status": "OFFLINE",
            "lastSeenAt": "2026-12-04T20:00:00Z"
        })))
        .expect(1)
        .mount(&server)
        .await;

    let config = AgentConfig::new(&server.uri()).unwrap();
    let client = ApiClient::new(&config).unwrap();
    client
        .heartbeat(TEST_TOKEN, HeartbeatStatus::Offline)
        .await
        .unwrap();
}
