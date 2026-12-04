// Tests for the logic inside install.sh, run through bash with BOXSET_LIB=1 (functions
// loaded, nothing executed). Needs bash and jq, like the installer itself.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const script = join(root, 'install.sh');

function sh(body: string, input?: string): string {
  return execFileSync('bash', ['-c', `set -euo pipefail; BOXSET_LIB=1 source "${script}"; ${body}`], {
    input,
    encoding: 'utf8',
    env: { ...process.env, BOXSET_LIB: '1' },
  });
}

describe('install.sh', () => {
  it('is valid bash with an up to date catalog', () => {
    execFileSync('bash', ['-n', script]);
    execFileSync('node', [join(root, 'scripts/embed-catalog.mjs'), '--check']);
  });

  describe('resolve_apps', () => {
    const resolve = (server: string, picked: string[]) => JSON.parse(sh(`resolve_apps ${server}`, JSON.stringify(picked)));

    it('adds dependencies and the media server, in catalog order', () => {
      expect(resolve('plex', ['seerr'])).toEqual(['sonarr', 'radarr', 'prowlarr', 'qbittorrent', 'plex', 'seerr', 'jovi', 'glances', 'docker-proxy']);
    });
    it('drops Plex and Tautulli when Jellyfin is chosen', () => {
      const apps = resolve('jellyfin', ['sonarr', 'tautulli', 'plex']);
      expect(apps).toContain('jellyfin');
      expect(apps).not.toContain('plex');
      expect(apps).not.toContain('tautulli');
    });
    it('allows no media server', () => {
      expect(resolve('none', ['radarr'])).toEqual(['radarr', 'prowlarr', 'qbittorrent', 'jovi', 'glances', 'docker-proxy']);
    });
  });

  it('reads back exactly what env_line wrote', () => {
    for (const v of ['plain=+/', `it's "q" $x \\ end`, 'a\\\\b', '']) {
      const out = sh(`f=$(mktemp); env_line K "$1" >"$f"; env_get "$f" K`.replace('"$1"', `'${v.replace(/'/g, `'\\''`)}'`));
      expect(out).toBe(v);
    }
  });

  it('writes env values compose can read back', () => {
    const out = sh(`env_line A 'plain=+/'; env_line B "it's \\"q\\" \\$x \\\\"`);
    expect(out).toBe(`A='plain=+/'\nB="it's \\"q\\" \\$x \\\\"\n`);
  });

  it('finishes the Plex step when Plex Auto Languages is not installed (regression)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-plex-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['sonarr', 'plex'] }));
    const out = sh(`INSTALL_DIR="${dir}"; plex_followup; echo "status=$?"; printf '%s\\n' "\${MANUAL[@]}"`);
    expect(out).toContain('status=0');
    expect(out).toMatch(/Plex: open http:\/\/.*:32400\/web/);
    expect(out).not.toContain('Plex Auto Languages');
  });

  it('writes a setup report jovi can read: steps, to-dos, apps and how to sign in, no secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-report-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['sonarr', 'plex', 'unpackerr', 'jovi'], dataDir: '/mnt/media' }));
    const out = sh(`INSTALL_DIR="${dir}"; DRY_RUN=0; LAN_IP=192.168.1.61; FAILED_STEPS=0; PREFS_APPLIED=true
      STEP_PHASE=connect; print_steps < <(printf 'STEP\\tdone\\tsonarr\\tSonarr: login\\tLogin set\\nSTEP\\tfailed\\tsonarr\\tSonarr: x\\toops\\n') >/dev/null 2>&1
      MANUAL=("Plex: sign in"); write_report; cat "${dir}/setup-report.json"; stat -c %a "${dir}/setup-report.json"`);
    const [json, mode] = [out.slice(0, out.lastIndexOf('}') + 1), out.slice(out.lastIndexOf('}') + 1).trim()];
    const r = JSON.parse(json);
    expect(mode).toBe('644');
    expect(r.address).toBe('192.168.1.61');
    expect(r.failed).toBe(1);
    expect(r.preferences).toBe(true);
    expect(r.todo).toEqual(['Plex: sign in']);
    expect(r.steps).toEqual([
      { phase: 'connect', status: 'done', title: 'Sonarr: login', detail: 'Login set' },
      { phase: 'connect', status: 'failed', title: 'Sonarr: x', detail: 'oops' },
    ]);
    // Only installed apps with a web page; Plex opens at /web.
    expect(r.apps.map((a: { id: string }) => a.id)).toEqual(['sonarr', 'plex', 'jovi']);
    expect(r.apps.find((a: { id: string }) => a.id === 'plex')).toMatchObject({ login: 'account', url: 'http://192.168.1.61:32400/web' });
    expect(json).not.toMatch(/password|api_?key|token/i);
  });

  it('signs in to Plex by link: shows the link, waits for the token, then fetches a claim', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-plex-pin-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['plex'] }));
    writeFileSync(join(dir, '.env'), '');
    writeFileSync(join(dir, 'answers.json'), JSON.stringify({ plexSignIn: true }));
    // Fake plex.tv: a PIN, no token on the first poll, a token on the second, then a claim.
    const out = sh(`INSTALL_DIR="${dir}"; ANSWERS="${dir}/answers.json"; CAN_ASK=0; polls=0
      sleep() { :; }
      plex_tv() { echo "$1 $2 \${3:-}" >>"${dir}/calls"
        case "$2" in
          /api/v2/pins?strong=true) echo '{"id":42,"code":"abcd"}' ;;
          /api/v2/pins/42) if [ -s "${dir}/polled" ]; then echo '{"authToken":"tok123"}'; else echo x >"${dir}/polled"; echo '{"authToken":null}'; fi ;;
          /api/claim/token.json) echo '{"token":"claim-xyz"}' ;;
        esac; }
      plex_sign_in 2>&1; echo "TOKEN=$(env_get "${dir}/.env" PLEX_TOKEN) CLAIM=$(env_get "${dir}/.env" PLEX_CLAIM) CID=$(env_get "${dir}/.env" PLEX_CLIENT_ID)"; cat "${dir}/calls"`);
    expect(out).toMatch(/https:\/\/app\.plex\.tv\/auth#\?clientID=boxset-[0-9a-f]{32}&code=abcd/);
    expect(out).toMatch(/TOKEN=tok123 CLAIM=claim-xyz CID=boxset-[0-9a-f]{32}/);
    expect(out).toContain('GET /api/claim/token.json tok123');
  });

  it('links Tautulli to Plex through its config.ini while it is stopped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-tautulli-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['plex', 'tautulli'] }));
    mkdirSync(join(dir, 'config/tautulli'), { recursive: true });
    const ini = ['[General]', 'first_run_complete = 0', '[PMS]', 'pms_identifier = ""', 'pms_ip = 127.0.0.1', 'pms_is_remote = 0', 'pms_name = ""',
      'pms_port = 32400', 'pms_token = ""', 'pms_ssl = 0', 'pms_url = ""', 'pms_url_manual = 0', 'pms_web_url = ""', ''].join('\n');
    writeFileSync(join(dir, 'config/tautulli/config.ini'), ini);
    const out = sh(`INSTALL_DIR="${dir}"
      curl() { case "$*" in *identity*) echo '<MediaContainer machineIdentifier="abc123def" version="1"/>' ;; *) echo '<MediaContainer friendlyName="Box & Co" x="1">' ;; esac; }
      compose() { echo "compose $*" >>"${dir}/calls"; }
      tautulli_link_plex 'tok/en&1' 2>&1; cat "${dir}/calls"; cat "${dir}/config/tautulli/config.ini"`);
    expect(out).toContain('compose stop tautulli');
    expect(out).toContain('compose start tautulli');
    expect(out).toContain('pms_identifier = abc123def');
    expect(out).toContain('pms_ip = host.docker.internal');
    expect(out).toContain('pms_url = http://host.docker.internal:32400');
    expect(out).toContain('pms_token = tok/en&1');
    expect(out).toContain('pms_name = Box & Co');
    expect(out).toContain('first_run_complete = 1');
  });

  it('keeps optional API keys from the answers or the last run, and sets the ComicVine key in Mylar while it is stopped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-keys-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['mylar3', 'kometa'] }));
    writeFileSync(join(dir, '.env'), "TMDB_API_KEY='0a1b2c'\n");
    writeFileSync(join(dir, 'answers.json'), JSON.stringify({ comicvineKey: ' aa00ff99 ' }));
    mkdirSync(join(dir, 'config/mylar3/mylar'), { recursive: true });
    writeFileSync(join(dir, 'config/mylar3/mylar/config.ini'), '[CV]\ncomicvine_api = None\ncv_only = True\n');
    const out = sh(`INSTALL_DIR="${dir}"; ANSWERS="${dir}/answers.json"; CAN_ASK=0; APPS_JSON='["mylar3","kometa"]'
      compose() { echo "compose $*" >>"${dir}/calls"; }
      ask_keys; echo "CV=[$COMICVINE_KEY] TMDB=[$TMDB_KEY]"; mylar_comicvine 2>&1; mylar_comicvine 2>&1; cat "${dir}/calls"; cat "${dir}/config/mylar3/mylar/config.ini"`);
    expect(out).toContain('CV=[aa00ff99] TMDB=[0a1b2c]');
    expect(out).toContain('comicvine_api = aa00ff99');
    expect(out.match(/compose stop mylar3/g)).toHaveLength(1); // the second run sees it is already set
  });

  it('skips Plex sign-in when the answers say no', () => {
    const dir = mkdtempSync(join(tmpdir(), 'boxset-plex-no-'));
    writeFileSync(join(dir, 'boxset.json'), JSON.stringify({ apps: ['plex'] }));
    writeFileSync(join(dir, '.env'), '');
    writeFileSync(join(dir, 'answers.json'), JSON.stringify({ plexSignIn: false }));
    const out = sh(`INSTALL_DIR="${dir}"; ANSWERS="${dir}/answers.json"; CAN_ASK=0
      plex_tv() { echo CALLED; }; plex_sign_in 2>&1; echo "TOKEN=[$(env_get "${dir}/.env" PLEX_TOKEN)]"`);
    expect(out).not.toContain('CALLED');
    expect(out).toContain('TOKEN=[]');
  });

  describe('disk detection', () => {
    // A PC with: system disk (sda), a blank 2 TB disk (sdb), an unmounted ext4 partition
    // labelled Films (sdc1), a desktop-mounted exFAT stick (sdd1), a mounted data disk
    // (nvme1n1p1), a small blank disk (sde), and a loop device.
    const lsblk = {
      blockdevices: [
        { name: 'sda', path: '/dev/sda', size: 256e9, type: 'disk', fstype: null, mountpoints: [null], model: 'SSD', ro: false, label: null,
          children: [
            { name: 'sda1', path: '/dev/sda1', size: 1e9, type: 'part', fstype: 'vfat', mountpoints: ['/boot/efi'], ro: false, label: null },
            { name: 'sda2', path: '/dev/sda2', size: 255e9, type: 'part', fstype: 'ext4', mountpoints: ['/'], ro: false, label: null },
            { name: 'sda3', path: '/dev/sda3', size: 50e9, type: 'part', fstype: 'ntfs', mountpoints: [null], ro: false, label: 'Windows' },
          ] },
        { name: 'sdb', path: '/dev/sdb', size: 2e12, type: 'disk', fstype: null, mountpoints: [null], model: 'WD Red', ro: false, label: null },
        { name: 'sdc', path: '/dev/sdc', size: 4e12, type: 'disk', fstype: null, mountpoints: [null], model: 'Elements', ro: false, label: null,
          children: [{ name: 'sdc1', path: '/dev/sdc1', size: 4e12, type: 'part', fstype: 'ext4', mountpoints: [null], ro: false, label: 'Films' }] },
        { name: 'sdd', path: '/dev/sdd', size: 64e9, type: 'disk', fstype: null, mountpoints: [null], model: 'Stick', ro: false, label: null,
          children: [{ name: 'sdd1', path: '/dev/sdd1', size: 64e9, type: 'part', fstype: 'exfat', mountpoints: ['/media/me/STICK'], ro: false, label: 'STICK' }] },
        { name: 'nvme1n1', path: '/dev/nvme1n1', size: 1e12, type: 'disk', fstype: null, mountpoints: [null], model: 'NVMe', ro: false, label: null,
          children: [{ name: 'nvme1n1p1', path: '/dev/nvme1n1p1', size: 1e12, type: 'part', fstype: 'xfs', mountpoints: ['/mnt/data'], ro: false, label: null }] },
        { name: 'sde', path: '/dev/sde', size: 4e9, type: 'disk', fstype: null, mountpoints: [null], model: 'Tiny', ro: false, label: null },
        { name: 'loop0', path: '/dev/loop0', size: 1e8, type: 'loop', fstype: 'squashfs', mountpoints: ['/snap/core/1'], ro: true, label: null },
      ],
    };
    const dir = mkdtempSync(join(tmpdir(), 'boxset-disks-'));
    const fixture = join(dir, 'lsblk.json');
    writeFileSync(fixture, JSON.stringify(lsblk));
    const fakes = `
      lsblk() { cat "${fixture}"; }
      df() { local mp=\${!#}; printf 'Size Avail\\n'; case $mp in /mnt/data) echo 1000000000000 600000000000 ;; /media/me/STICK) echo 64000000000 60000000000 ;; *) echo 255000000000 200000000000 ;; esac; }
      findmnt() { local t=\${!#}; case $t in /) echo /dev/sda2 ;; /mnt/data) echo /dev/nvme1n1p1 ;; /media/me/STICK) echo /dev/sdd1 ;; *) echo /dev/sda2 ;; esac; }
      mountpoint() { return 1; }
      ROOT_SIZE=255000000000 ROOT_FREE=200000000000
      find_disks
      printf 'OPT %s\\n' "\${DISK_OPTS[@]}"
      printf 'SKIP %s\\n' "\${DISK_SKIPPED[@]}"`;
    const out = sh(fakes).trim().split('\n');
    const opts = out.filter((l) => l.startsWith('OPT ')).map((l) => l.slice(4).split('|'));
    const kinds = Object.fromEntries(opts.map((o) => [o[1] || o[2], o[0]]));

    it('offers root, mounted, unmounted and blank disks', () => {
      expect(kinds).toEqual({
        '/dev/sda2': 'root',
        '/dev/sdb': 'blank',
        '/dev/sdc1': 'unmounted',
        '/dev/nvme1n1p1': 'mounted',
      });
    });
    it('puts data in sensible places', () => {
      const data = Object.fromEntries(opts.map((o) => [o[0], o[6]]));
      expect(data.root).toBe('/srv/boxset');
      expect(data.mounted).toBe('/mnt/data/boxset');
      expect(data.unmounted).toBe('/mnt/Films/boxset');
      expect(data.blank).toBe('/mnt/media');
    });
    it('never offers partitions on the system disk, tiny disks or loop devices', () => {
      const all = out.join('\n');
      expect(all).not.toContain('/dev/sda3');
      expect(all).not.toContain('/dev/sde');
      expect(all).not.toContain('loop');
    });
    it('skips exFAT with the reason', () => {
      expect(out.filter((l) => l.startsWith('SKIP '))).toEqual([
        expect.stringMatching(/^SKIP \/media\/me\/STICK \(exfat cannot do hardlinks/),
      ]);
    });
  });
});
