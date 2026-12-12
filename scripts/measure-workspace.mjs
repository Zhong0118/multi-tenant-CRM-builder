// Use only isolated demo instances with identical fixtures. Node 24.
const password = process.env.CRM_SHOWCASE_PASSWORD;
if (!password) throw new Error("Set CRM_SHOWCASE_PASSWORD");
const ports = process.argv.slice(2);
if (!ports.length) ports.push("3001");
if (
  ports.length > 2 ||
  new Set(ports).size !== ports.length ||
  ports.some((port) => !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
) {
  throw new Error("Expected one or two distinct loopback ports");
}

async function login(port, phone) {
  const api = `http://127.0.0.1:${port}/api/v1`;
  const response = await fetch(api + "/auth/login", {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({
      phone,
      password,
      deviceKey: "crm-benchmark",
      deviceSummary: "Local demo benchmark",
    }),
  });
  if (!response.ok) throw new Error("Demo login failed: " + response.status);
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  await response.arrayBuffer();
  return { api, cookie, port };
}

async function measure({ api, cookie }, path) {
  const start = performance.now();
  const response = await fetch(api + "/workspaces/nebula-demo" + path, {
    headers: { cookie },
    redirect: "error",
  });
  if (!response.ok) throw new Error(path + " " + response.status);
  const data = await response.json();
  if (
    path.includes("dashboards") &&
    (data.state !== "READY" ||
      data.widgets.some((widget) => widget.state !== "READY"))
  ) {
    throw new Error("Dashboard unavailable");
  }
  return performance.now() - start;
}

for (const [role, phone] of [
  ["admin", "18800001001"],
  ["employee", "18800001003"],
]) {
  const clients = await Promise.all(ports.map((port) => login(port, phone)));
  for (const path of [
    "/objects/opportunities/records?page=1&limit=20",
    "/follow-ups/workbench",
    "/dashboards/overview",
  ]) {
    const timings = new Map(ports.map((port) => [port, []]));
    for (let i = -3; i < 30; i++) {
      // Alternate which build goes first. There is only one in-flight read.
      for (const client of i % 2 ? [...clients].reverse() : clients) {
        const elapsed = await measure(client, path);
        if (i >= 0) timings.get(client.port).push(elapsed);
      }
    }
    for (const [port, samples] of timings) {
      samples.sort((a, b) => a - b);
      console.log(
        port,
        role,
        path,
        "p50",
        samples[14].toFixed(1),
        "p95",
        samples[28].toFixed(1),
        "ms",
      );
    }
  }
}
