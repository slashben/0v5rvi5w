import type { SessionView } from '@0v5rvi5w/service/store';
import type { Route } from './route';

export interface WorkspacesProps {
  views: SessionView[];
  route: Route;
  hidden: boolean;
  onOpenSession: (key: string) => void;
}

export function Workspaces({ hidden }: WorkspacesProps) {
  return (
    <div class="workspaces" hidden={hidden}>
      <div class="viewer-empty">Choose a file.</div>
    </div>
  );
}
