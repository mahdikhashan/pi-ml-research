//! Example: call the pi service's `Complete` from Rust.
//!
//! The service must be running (the backend starts it; or `node agent/dist/agent.mjs` with
//! PMR_PI_TOKEN set). Usage:
//!   PMR_PI_TOKEN=<token> cargo run -- 127.0.0.1:<port> [provider] [model]
//! It asks the `namer` role (on claude-code/haiku by default) to label a research question and prints
//! the JSON the service returns, which is valid against the schema below.
use tonic::metadata::MetadataValue;
use tonic::Request;

pub mod pi {
    pub mod v1 {
        tonic::include_proto!("pi.v1");
    }
}

use pi::v1::{pi_client::PiClient, CompleteRequest, Model};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let addr = args.next().ok_or("usage: pi-client-example <host:port> [provider] [model]")?;
    let provider = args.next().unwrap_or_else(|| "claude-code".into());
    let model = args.next().unwrap_or_else(|| "haiku".into());
    let token = std::env::var("PMR_PI_TOKEN").map_err(|_| "set PMR_PI_TOKEN to the service's token")?;

    let mut client = PiClient::connect(format!("http://{addr}")).await?;
    let schema = r#"{"type":"object","properties":{"label":{"type":"string"}},"required":["label"],"additionalProperties":false}"#;
    let mut req = Request::new(CompleteRequest {
        agent: "namer".into(),
        system_prompt: "You name research questions with a short label.".into(),
        content: "Question: Can state space models match attention on associative recall?".into(),
        json_schema: schema.into(),
        model: Some(Model { provider, id: model, reasoning: String::new() }),
        run_id: "rust-example".into(),
        ..Default::default()
    });
    req.metadata_mut().insert("authorization", MetadataValue::try_from(format!("Bearer {token}"))?);
    let res = client.complete(req).await?.into_inner();
    println!("{}", res.json);
    eprintln!("{}/{} · {} ms · attempts {}", res.provider, res.model, res.duration_ms, res.attempts);
    Ok(())
}
