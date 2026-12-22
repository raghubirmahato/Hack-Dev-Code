/** Import the factory without evaluating an ordinary release configuration. */
export { createElectronBuilderConfig, resolveGitHubUpdateRepository } from '../electron-builder.config.mjs'

/**
 * Find the people and scans for the video studio that go beside the archive.
 * @param env - HACKDEV_VIDEO_LIBRARY names another folder, or `none` to leave the library out.
 * @param built - where this checkout builds the library.
 * @returns the resource to copy, or none when this checkout has not built one.
 * @throws when the named folder is missing, or a folder holds only part of a library.
 */
export function videoLibraryResources(env: NodeJS.ProcessEnv, built?: string): { from: string, to: 'video-library' }[]
