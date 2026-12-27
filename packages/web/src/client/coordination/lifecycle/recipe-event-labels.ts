import { numberField, textField } from '../event-data-fields.ts';

export { numberField, textField };

const RECIPE_KIND_LABELS: Readonly<Record<string, string>> = {
  workflow: 'Workflow',
  council: 'Council',
  review: 'Pair review',
  'pair-review': 'Pair review',
  'map-reduce': 'Parallel run',
  map_reduce: 'Parallel run',
};

function recipeKindLabel(id: string): string {
  const known = RECIPE_KIND_LABELS[id.toLowerCase()];
  if (known !== undefined) return known;
  const human = id.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (human === '') return id;
  return `${human.charAt(0).toUpperCase()}${human.slice(1)}`;
}

export function titleCaseRecipe(type: string, data?: Readonly<Record<string, unknown>>): string {
  const parts = type.split('.').filter((part) => part !== '');
  if (parts[0] === 'recipe' && parts[1] === 'workflow' && parts[2] === 'step') {
    const stepId = (data !== undefined ? textField(data, 'stepId') : undefined) ?? parts[4];
    const phase = (data !== undefined ? textField(data, 'phase') : undefined) ?? parts[3] ?? 'step';
    return stepId ? `Workflow · step · ${phase} · ${stepId}` : `Workflow · step · ${phase}`;
  }
  if (parts[0] === 'recipe' && parts[1] === 'council') {
    const round = data !== undefined ? numberField(data, 'round') : undefined;
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    return round !== undefined
      ? `Council round ${round}${action ? ` · ${action}` : ''}`
      : `Council ${action}`;
  }
  if (parts[0] === 'recipe' && parts[1] === 'review') {
    const round = data !== undefined ? numberField(data, 'round') : undefined;
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    return round !== undefined
      ? `Pair review pass ${round}${action ? ` · ${action}` : ''}`
      : `Pair review ${action}`;
  }
  if (parts[0] === 'recipe' && parts.length >= 2) {
    const recipeId = parts[1] ?? 'recipe';
    const label = recipeKindLabel(recipeId);
    const round = data !== undefined ? numberField(data, 'round') : undefined;
    const explicitPhase = data !== undefined ? textField(data, 'phase') : undefined;
    const action = parts.slice(2).join(' ').replace(/[_-]+/g, ' ');
    const detail = explicitPhase ?? (action !== '' ? action : undefined);
    return [label, round !== undefined ? `round ${round}` : undefined, detail].filter(Boolean).join(' · ');
  }
  const subject = parts
    .slice(1)
    .map((part) => part.replace(/[_-]+/g, ' '))
    .join(' · ');
  return subject === '' ? type : `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
}
