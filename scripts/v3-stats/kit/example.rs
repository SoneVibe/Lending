// Run from the repository root. The local Node adapter emits one JSON route per line.
use std::{env, process::Command};

fn main() -> std::io::Result<()> {
    let recipient = env::args().nth(1).expect("Pass a public recipient address");
    for fee in [10, 50] {
        let request = format!(r#"{{
            "chainId":56, "fee":{fee}, "amountIn":"1000000000000000000",
            "tokenIn":"0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3",
            "tokenOut":"0x55d398326f99059fF775485246999027B3197955"
        }}"#);
        let status = Command::new("node")
            .args(["scripts/v3-stats/kit/route.mjs", "prepare", &request, &recipient])
            .status()?;
        if !status.success() {
            return Err(std::io::Error::other("Route unavailable"));
        }
    }
    Ok(())
}
