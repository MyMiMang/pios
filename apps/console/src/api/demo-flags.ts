/**
 * Demo-only switch (`?demo=1&demoNet=fail`): installs without a fixed proxy fail on the network,
 * a selected driver mirror or fixed proxy can succeed. Lets reviewers see the "配固定代理后重试" flow without a real network.
 */
export function demoNetworkFailureActive(): boolean {
  const loc = (globalThis as { readonly location?: { readonly search?: string } }).location;
  return typeof loc?.search === "string" && new URLSearchParams(loc.search).get("demoNet") === "fail";
}
