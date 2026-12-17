// Node 22+ and Workers. One client per authenticated engine. Never expose in frontend code.
export function guard({ origin, engine, token, transport = fetch }) {
  if (
    new URL(origin).origin !== origin ||
    !origin.startsWith('https://') ||
    typeof token !== 'string' ||
    token.length < 32 ||
    !engine
  )
    throw Error('Use an HTTPS origin and a distinct runner key.');
  const call = async (input) => {
    const r = await transport(origin + '/api/coordinate', {
      method: 'POST',
      redirect: 'manual', // Workers throw on the "error" mode; a 3xx is refused below
      headers: {
        Authorization: 'Bearer ' + token,
        'X-WCC-Engine': engine,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10000),
    });
    if (r.status >= 300 && r.status < 400)
      throw Object.assign(Error('Coordination redirected; not followed'), { status: r.status });
    const result = await r.json();
    if (!r.ok || result.error)
      throw Object.assign(Error(result.error || 'Coordination unavailable'), { status: r.status });
    return result;
  };
  const heartbeat = (version, mode = 'observe') => call({ action: 'heartbeat', version, mode });
  const status = ({ requestId, fence }) => call({ action: 'status', requestId, fence });
  async function conditional({
    site,
    scope,
    requestId = crypto.randomUUID(),
    read,
    compareAndSet,
    verify,
    record,
  }) {
    if ([read, compareAndSet, verify, record].some((f) => typeof f !== 'function'))
      throw Error('Supply read, compareAndSet, verify, and private journal callbacks.');
    const { url, postId, revision } = await read();
    const claim = await call({ action: 'reserve', site, scope, requestId, url, postId, revision });
    if (!claim.ok || !Number.isSafeInteger(claim.fence) || claim.phase !== 'reserved')
      throw Error('Missing reservation.');
    const operation = { requestId, fence: claim.fence };
    const finish = (outcome, proof) => call({ ...operation, action: 'finish', outcome, proof });
    let fresh;
    try {
      await record({ ...operation, site, scope, url, postId, revision });
      fresh = await read();
      if (fresh.postId !== postId || fresh.url !== url || fresh.revision !== revision)
        throw Error('Identity or revision changed. Re-plan.');
    } catch (e) {
      await finish('aborted').catch(() => {});
      throw e;
    }
    // Never retry or infer permission from a timeout, heartbeat, or status response.
    const permit = await call({ ...operation, action: 'begin', currentRevision: fresh.revision });
    if (
      !permit.ok ||
      permit.fence !== claim.fence ||
      permit.permission !== 'one-conditional-attempt' ||
      !(permit.leaseUntil > Date.now() / 1000)
    )
      throw Error('No current authorization.');
    let proof;
    try {
      // This callback must enforce the revision and the fence atomically at destination.
      const result = await compareAndSet({ ...operation, expected: fresh, leaseUntil: permit.leaseUntil });
      proof = await verify(result, await read());
      if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof))
        throw Error('Read-back did not prove the result.');
    } catch (e) {
      await finish('uncertain').catch(() => {});
      throw e;
    }
    await finish('verified', proof);
    return { ...operation, proof };
  }
  return { heartbeat, conditional, status, call };
}
