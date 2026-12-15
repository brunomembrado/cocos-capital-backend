// Browser client for an approved HTTPS callback. Keep access tokens in memory.
export async function login(authorizeUrl) {
  const url = new URL(authorizeUrl);
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const state = crypto.randomUUID();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  sessionStorage.setItem(
    "oauth",
    JSON.stringify({ state, verifier, authorizeUrl }),
  );
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  location.assign(url);
}
export async function callback() {
  const { state, verifier, authorizeUrl } = JSON.parse(
    sessionStorage.getItem("oauth"),
  );
  sessionStorage.removeItem("oauth");
  const url = new URL(authorizeUrl);
  const response = new URL(location.href);
  const code = response.searchParams.get("code");
  if (!code || state !== response.searchParams.get("state"))
    throw Error("Invalid callback");
  history.replaceState(null, "", location.pathname);
  const result = await fetch(new URL("/oauth2/token", url), {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: url.searchParams.get("client_id"),
      redirect_uri: url.searchParams.get("redirect_uri"),
      code,
      code_verifier: verifier,
    }),
  });
  if (!result.ok) throw Error("Token exchange failed");
  return (await result.json()).access_token;
}
