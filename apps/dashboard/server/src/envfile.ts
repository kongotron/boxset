// Compose-style env files (.env, vpn.env). Quoting matches env_line in the install script:
// single quotes unless the value has one, then double quotes with \ " $ escaped.

export function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    } else if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\([\\"$])/g, '$1');
    }
    out.set(key, value);
  }
  return out;
}

export function envLine(key: string, value: string): string {
  if (!value.includes("'")) return `${key}='${value}'`;
  return `${key}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')}"`;
}

export function serializeEnv(entries: Iterable<[string, string]>): string {
  return [...entries].map(([k, v]) => envLine(k, v)).join('\n') + '\n';
}
