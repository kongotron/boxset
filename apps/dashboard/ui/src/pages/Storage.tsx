import { Link } from 'react-router';
import { Lightbulb } from 'lucide-react';
import { useQuery } from '../lib/useQuery';
import type { Disk } from '../lib/types';
import { bytes } from '../lib/format';
import { Async, PageHead, Panel } from '../components/ui';
import { Breakdown, DiskMeter, diskLevel, slices } from '../components/Disk';

export default function Storage() {
  const q = useQuery<Disk[]>('/disk', { pollMs: 60_000 });
  return (
    <>
      <PageHead title="Storage" sub="How full the disks are and what is taking up the space. Folder sizes are counted once an hour." />
      <Async q={q} label="Measuring the disks">
        {(disks) => (
          <div className="stack">
            {disks.map((d) => (
              <Panel key={d.path} title={undefined}>
                <div className="stack" style={{ gap: 20 }}>
                  <DiskMeter disk={d} size="lg" />
                  {d.breakdown && (
                    <div className="stack" style={{ gap: 10 }}>
                      <h3 style={{ fontSize: 16, fontWeight: 650 }}>What is using it</h3>
                      <Breakdown disk={d} />
                    </div>
                  )}
                  <Advice disk={d} />
                </div>
              </Panel>
            ))}
            {!disks.length && <p className="empty">No disks reported yet.</p>}
          </div>
        )}
      </Async>
    </>
  );
}

function Advice({ disk }: { disk: Disk }) {
  const level = diskLevel(disk.percent);
  if (level === 'ok') return null;
  const parts = slices(disk).sort((a, b) => b.bytes - a.bytes);
  const biggest = parts[0];
  const downloads = parts.find((p) => p.key === 'torrents');
  const isSystem = !disk.breakdown;
  return (
    <div className={`notice ${level === 'bad' ? 'bad' : 'warn'}`}>
      <Lightbulb aria-hidden="true" />
      <div className="stack" style={{ gap: 8 }}>
        <strong>{level === 'bad' ? `Only ${bytes(disk.freeBytes)} left. Time to make some room.` : 'Getting full. Worth a tidy before it becomes a problem.'}</strong>
        {isSystem ? (
          <p className="small">
            This disk holds the apps and their settings, not your media. It grows slowly from app backups and old app versions. If it keeps climbing, ask whoever
            set up the box to take a look.
          </p>
        ) : (
          <ul className="small" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>
            {biggest && (
              <li>
                {biggest.label} is the biggest at {bytes(biggest.bytes)}. Deleting series or films you have finished with, from inside Sonarr or Radarr, frees the most space.
              </li>
            )}
            {downloads && downloads.bytes > disk.totalBytes * 0.05 && (
              <li>
                {bytes(downloads.bytes)} is in the downloads folder. Most of that is shared with your library rather than taking extra room, but anything stuck or
                never imported can be removed in qBittorrent.
              </li>
            )}
            <li>
              At 100%, new downloads stop and apps start to misbehave. boxset can message you before then: set that up on the{' '}
              <Link to="/notifications">Notifications page</Link>.
            </li>
            <li>If it fills up again quickly, the long-term fix is a bigger disk.</li>
          </ul>
        )}
      </div>
    </div>
  );
}
