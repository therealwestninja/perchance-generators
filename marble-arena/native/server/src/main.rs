//! `ma-server` — thin binary over the reusable hub library. Everything lives in `server::lib`; this just runs it.
//! Run: `ma-server` (defaults to 0.0.0.0:8080, or $MA_ADDR).

#[tokio::main]
async fn main() {
    server::run_from_env().await;
}
