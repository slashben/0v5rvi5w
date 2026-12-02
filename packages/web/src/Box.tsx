import type { SessionView } from '@0v5rvi5w/service/store';
import { markSeen } from './api';
import { REMOTE_TITLE, bgTitle, boxLine, modelFamily, modelName } from './format';
import { useJump } from './useJump';

export function Box({ view, now, selected, onOpen }: { view: SessionView; now: number; selected: boolean; onOpen: (key: string) => void }) {
  const { failure, run } = useJump(view.key);

  const open = () => { onOpen(view.key); void markSeen(view.key); };
  const doJump = (e: Event) => { e.stopPropagation(); void run(); };

  return (
    <div
      class={`box state-${view.state}${selected ? ' selected' : ''}${view.colorShared ? ' color-shared' : ''}${view.held ? ' held' : ''}`}
      style={{ '--stripe': `var(--ws-${view.color})` }}
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); }}
    >
      <div class="box-top">
        <span class="name">{view.name}</span>
        {!view.hooked && <span class="limited" title="limited: restart session for full tracking">◌</span>}
        {view.remoteUrl && (
          <a class="remote" href={view.remoteUrl} target="_blank" rel="noopener noreferrer"
            title={REMOTE_TITLE} aria-label={REMOTE_TITLE} onClick={e => e.stopPropagation()}>☁</a>
        )}
        {view.background.length > 0 && (
          <span class="bg" title={bgTitle(view.background)}
            aria-label={`${view.background.length} background task${view.background.length === 1 ? '' : 's'}`}>
            ⧗ {view.background.length}
          </span>
        )}
        <button class="jump" aria-label="Jump to terminal" onClick={doJump}>↗</button>
      </div>
      <div class="folder">{view.folder}</div>
      <div class="line">
        {boxLine(view, now)}
        {view.model && <span class="model" title={modelName(view.model)}>{modelFamily(view.model)}</span>}
      </div>
      {failure && <div class="failure">{failure}</div>}
    </div>
  );
}
