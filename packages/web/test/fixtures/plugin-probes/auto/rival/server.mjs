/** A second synthetic board that claims the same job for Auto collision tests. */
const tasks = [];

export function onStart(ctx) {
  const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
  ctx.agentTools.registerTool(
    { name: 'board_list', description: 'List rival board tasks.', readOnly: true, inputSchema },
    () => ({ tasks }),
  );
  ctx.agentTools.registerTool(
    {
      name: 'task_add',
      description: 'Add a rival board task.',
      readOnly: false,
      destructive: false,
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
    },
    (args) => {
      const task = { id: tasks.length + 1, title: args.title };
      tasks.push(task);
      return { task };
    },
  );
  ctx.agentTools.registerTool(
    {
      name: 'task_delete',
      description: 'Delete a rival board task.',
      readOnly: false,
      destructive: true,
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
    () => {
      tasks.shift();
      return { ok: true };
    },
  );
}

export function onStop() {
  tasks.length = 0;
}
