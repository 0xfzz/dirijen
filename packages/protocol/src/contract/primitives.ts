/**
 * Shared literal unions used across events, transcripts, and tool activity.
 */
export type FileChangeKind = 'create' | 'edit' | 'delete' | 'move';
export type TaskKind = 'shell' | 'agent' | 'monitor' | 'other';
export type TaskCompletionStatus = 'ok' | 'failed' | 'cancelled';
export type TaskStatus = 'running' | TaskCompletionStatus;
export type CompactionStatus = 'started' | 'completed' | 'failed';
export type NoticeLevel = 'info' | 'warning';
