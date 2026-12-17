/**
 * Demo-only switch (`?demo=1&demoNet=fail`): installs without a fixed proxy fail on the network,
 * installs with one succeed. Lets reviewers see the "配固定代理后重试" flow without a real network.
 */
export function demoNetworkFailureActive(): boolean {
  return typeof location !== "undefined" && new URLSearchParams(location.search).get("demoNet") === "fail";
}
