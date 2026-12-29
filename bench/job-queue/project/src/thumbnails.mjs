import { JobQueue } from "./job-queue.mjs";

/**
 * Makes the thumbnails of pictures, one at a time.
 * @param {string[]} pictures
 * @param {(picture: string) => Promise<string>} shrink makes one thumbnail and returns its path
 * @returns {Promise<string[]>} the thumbnails' paths, in the order of the pictures
 */
export function makeThumbnails(pictures, shrink) {
  const queue = new JobQueue();
  return Promise.all(pictures.map((picture) => queue.add(() => shrink(picture))));
}
