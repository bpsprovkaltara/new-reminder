/** Maps upstream HTTP success to the public proxy status without inspecting its body. */
export function waStatusProxyCode(upstreamOk: boolean): 200 | 502 {
  return upstreamOk ? 200 : 502;
}
