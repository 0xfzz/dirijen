export type {
  AnnotationDisplayMappingInput as AndroidDisplayMappingInput,
  AnnotationHistory as AndroidAnnotationHistory,
} from '@dirijen/plugin-annotation';
export {
  clampAnnotationPoint as clampAndroidAnnotationPoint,
  commitAnnotationHistory as commitAndroidAnnotationHistory,
  createAnnotationHistory as createAndroidAnnotationHistory,
  hitTestAnnotationMarks as hitTestAndroidAnnotationMarks,
  mapDisplayPointToSource,
  normalizeAnnotationMark as normalizeAndroidAnnotationMark,
  rectangleFromPoints,
  redoAnnotationHistory as redoAndroidAnnotationHistory,
  translateAnnotationMark as translateAndroidAnnotationMark,
  undoAnnotationHistory as undoAndroidAnnotationHistory,
} from '@dirijen/plugin-annotation';
