const encoder = new TextEncoder();

export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function bearerMatches(authorization, verifier) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? "")?.[1];
  return Boolean(token && /^[a-f0-9]{64}$/.test(verifier ?? "") && await sha256(token) === verifier);
}
