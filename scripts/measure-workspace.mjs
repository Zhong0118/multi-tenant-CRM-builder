// Local-only, read-only CRM requests after a normal demo login. Node 24.
const api = "http://127.0.0.1:3001/api/v1";
const password = process.env.CRM_SHOWCASE_PASSWORD;
if (!password) throw new Error("Set CRM_SHOWCASE_PASSWORD");
for (const [role, phone] of [
  ["admin", "18800001001"],
  ["employee", "18800001003"],
]) {
  const login = await fetch(api + "/auth/login", {
    method: "POST",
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
  if (!login.ok) throw new Error("Demo login failed: " + login.status);
  const cookie = login.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  for (const path of [
    "/objects/opportunities/records?page=1&limit=20",
    "/follow-ups/workbench",
    "/dashboards/overview",
  ]) {
    const samples = [];
    for (let i = -3; i < 30; i++) {
      const start = performance.now();
      const response = await fetch(api + "/workspaces/nebula-demo" + path, {
        headers: { cookie },
      });
      if (!response.ok) throw new Error(path + " " + response.status);
      const data = await response.json();
      if (
        path.includes("dashboards") &&
        (data.state !== "READY" ||
          data.widgets.some((widget) => widget.state !== "READY"))
      )
        throw new Error("Dashboard unavailable");
      if (i >= 0) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    console.log(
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
