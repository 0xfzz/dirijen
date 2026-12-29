import type { PluginAgentToolPluginDto } from '@dirijen/web-sdk/contracts';
import { AgentAccessView } from '../../plugins/agent-access/agent-access-panel.tsx';
import { GallerySection } from '../gallery-primitives.tsx';
import { GalleryViewportFrame, noAnswer } from '../gallery-workspace-shared.tsx';

const board = (id: string, name: string, autoMode: PluginAgentToolPluginDto['autoMode']) =>
  ({
    id,
    displayName: name,
    toolNames: ['board_list', 'task_add', 'task_delete'],
    tools: [
      { name: 'board_list', description: 'List tasks.', readOnly: true, destructive: false },
      { name: 'task_add', description: 'Add a task.', readOnly: false, destructive: false },
      { name: 'task_delete', description: 'Delete a task.', readOnly: false, destructive: true },
    ],
    readOnly: false,
    destructive: true,
    hasGuide: true,
    agent: {
      claims: ['tasks.board'],
      useWhen: 'Track or list tasks on a board shared with the user.',
      avoidWhen: 'Your own checklist for the current turn.',
    },
    autoMode,
  }) satisfies PluginAgentToolPluginDto;

const PLUGINS: readonly PluginAgentToolPluginDto[] = [
  board('example-board', 'Example Board', 'auto-write'),
  board('example-notes', 'Example Notes', 'mention'),
  {
    id: 'example-home-camera',
    displayName: 'Example Home Camera',
    toolNames: ['status'],
    tools: [{ name: 'status', description: 'Read camera state.', readOnly: true, destructive: false }],
    readOnly: true,
    destructive: false,
    hasGuide: true,
  },
];

export function PluginsSection() {
  return (
    <GallerySection
      id="workspace-plugins"
      title="Plugins · Agent access"
      description="Per-plugin switch between needing an @plugin mention and Auto (read, or read plus safe writes), with the job each plugin claims. States: default, saving, refused change, loading, empty."
    >
      <GalleryViewportFrame>
        <div className="space-y-4">
          <AgentAccessView
            state={{ plugins: PLUGINS, loading: false, error: null, busyId: null }}
            onModeChange={noAnswer}
          />
          <AgentAccessView
            state={{ plugins: PLUGINS, loading: false, error: null, busyId: 'example-board' }}
            onModeChange={noAnswer}
          />
          <AgentAccessView
            state={{
              plugins: PLUGINS,
              loading: false,
              error:
                "job 'tasks.board' already belongs to Auto plugin example-board; switch it to mention first",
              busyId: null,
            }}
            onModeChange={noAnswer}
          />
          <AgentAccessView
            state={{ plugins: [], loading: true, error: null, busyId: null }}
            onModeChange={noAnswer}
          />
          <AgentAccessView
            state={{ plugins: [], loading: false, error: null, busyId: null }}
            onModeChange={noAnswer}
          />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
