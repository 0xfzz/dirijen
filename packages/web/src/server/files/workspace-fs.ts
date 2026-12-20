/**
 * Thin HTTP-error adapter over the shared workspace-fs service in
 * `@dirijen/platform/workspace-fs`. All filesystem browsing/git logic lives in
 * the built-in platform service; this module only maps its typed errors onto
 * the web server's `HttpError` and preserves the existing route-facing shape.
 */

import {
  createDirectory as createDirectoryInPlatform,
  createWorkspaceFsService,
  listDirectoryFolders as listDirectoryFoldersInPlatform,
  listWorkspaceFiles as listWorkspaceFilesInPlatform,
  type WorkspaceFsDirsResponse,
  WorkspaceFsError,
  type WorkspaceFsFilesResponse,
} from '@dirijen/platform/workspace-fs';
import { HttpError } from '../http.ts';

function toHttpError(error: unknown): never {
  if (error instanceof WorkspaceFsError) {
    throw new HttpError(error.status, error.code, error.message);
  }
  throw error;
}

export { createWorkspaceFsService };

export async function listDirectoryFolders(
  rawPath?: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  try {
    return await listDirectoryFoldersInPlatform(rawPath, fallbackPath);
  } catch (error) {
    toHttpError(error);
  }
}

export async function createDirectory(
  parentRaw: string | undefined,
  rawName: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  try {
    return await createDirectoryInPlatform(parentRaw, rawName, fallbackPath);
  } catch (error) {
    toHttpError(error);
  }
}

export async function listWorkspaceFiles(input: {
  cwd: string;
  extraRoots?: readonly string[];
  query?: string;
  limit?: number;
  includeDirs?: boolean;
}): Promise<WorkspaceFsFilesResponse> {
  try {
    return await listWorkspaceFilesInPlatform(input);
  } catch (error) {
    toHttpError(error);
  }
}
