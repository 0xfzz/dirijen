export type {
  AnnotationDisplayMappingInput as BrowserDisplayMappingInput,
  AnnotationHistory as BrowserAnnotationHistory,
} from '@dirijen/plugin-annotation';
export {
  clampAnnotationPoint as clampBrowserAnnotationPoint,
  commitAnnotationHistory as commitBrowserAnnotationHistory,
  createAnnotationHistory as createBrowserAnnotationHistory,
  hitTestAnnotationMarks as hitTestBrowserAnnotationMarks,
  mapDisplayPointToSource,
  normalizeAnnotationMark as normalizeBrowserAnnotationMark,
  rectangleFromPoints,
  redoAnnotationHistory as redoBrowserAnnotationHistory,
  translateAnnotationMark as translateBrowserAnnotationMark,
  undoAnnotationHistory as undoBrowserAnnotationHistory,
} from '@dirijen/plugin-annotation';
