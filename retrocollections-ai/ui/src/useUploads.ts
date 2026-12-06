import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { getJobs, subscribe, type UploadJob } from './uploadQueue';

/** Pending uploads of a draft, with preview URLs. */
export const useUploads = (draftId: string) => {
  const all = useSyncExternalStore(subscribe, getJobs);
  const jobs = useMemo(() => all.filter((job) => job.draftId === draftId), [all, draftId]);
  const urls = useMemo(() => new Map<string, string>(), []);

  // One object URL per job, released when the job leaves the queue.
  for (const job of jobs) if (!urls.has(job.id)) urls.set(job.id, URL.createObjectURL(job.blob));
  useEffect(() => {
    const live = new Set(jobs.map((job) => job.id));
    for (const [id, url] of urls) {
      if (!live.has(id)) {
        URL.revokeObjectURL(url);
        urls.delete(id);
      }
    }
  }, [jobs, urls]);

  return jobs.map((job) => ({ ...job, url: urls.get(job.id)! })) as Array<UploadJob & { url: string }>;
};
