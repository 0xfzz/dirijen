import { expect, test } from 'bun:test';
import * as recipes from '../src/recipes/index.ts';

// This public entrypoint belongs under Node/Bun: its eager host imports are not
// available to the isolated recipe formal model. The model exercises the actual
// recipe implementations with their fake application ports.
test('recipe index exports the complete recipe runner surface', () => {
  expect(typeof recipes.runCouncil).toBe('function');
  expect(typeof recipes.runMapReduce).toBe('function');
  expect(typeof recipes.runPairReview).toBe('function');
  expect(typeof recipes.runWorkflow).toBe('function');
});
