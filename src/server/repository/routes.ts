import { Router } from 'express';
import { z } from 'zod';
import { GitHubClientError } from './githubClient';
import { parsePublicGitHubRepositoryUrl } from './repositoryUrl';
import { repositoryScanCoordinator } from './scanCoordinator';

const InspectSchema = z.object({
  repositoryUrl: z.string().min(1).max(300),
});

const StartScanSchema = z.object({
  repositoryUrl: z.string().min(1).max(300),
  branch: z.string().max(140).optional(),
  ownerId: z.string().max(128).nullable().optional(),
  limits: z
    .object({
      maxIndexedFiles: z.number().int().min(100).max(8000).optional(),
      maxFetchedSourceFiles: z.number().int().min(5).max(250).optional(),
      maxFileSizeBytes: z.number().int().min(8192).max(524288).optional(),
      maxTotalSourceBytes: z.number().int().min(131072).max(8388608).optional(),
      maxConcurrentRequests: z.number().int().min(1).max(6).optional(),
      maxParseDurationMs: z.number().int().min(2000).max(45000).optional(),
      maxOverallScanDurationMs: z.number().int().min(10000).max(120000).optional(),
      maxPersistedGraphNodes: z.number().int().min(20).max(350).optional(),
      maxPersistedGraphEdges: z.number().int().min(40).max(700).optional(),
    })
    .optional(),
});

const PreviewFileSchema = z.object({
  repositoryUrl: z.string().min(1).max(300),
  commitSha: z.string().regex(/^[a-f0-9]{7,40}$/i),
  filePath: z.string().min(1).max(500),
  blobSha: z.string().max(64).optional(),
});

function statusForGitHubError(err: GitHubClientError): number {
  if (err.code === 'REPO_NOT_FOUND' || err.code === 'BRANCH_NOT_FOUND') return 404;
  if (err.code === 'ACCESS_DENIED') return 403;
  if (err.code === 'RATE_LIMITED') return 429;
  if (err.code === 'UNTRUSTED_REDIRECT') return 400;
  if (err.code === 'CANCELLED') return 499;
  if (err.code === 'TIMEOUT') return 504;
  return err.status && err.status >= 400 && err.status < 600 ? err.status : 502;
}

export function createRepositoryRouter(): Router {
  const router = Router();

  // Inspect public GitHub repository metadata & discover branches
  router.post('/inspect', async (req, res) => {
    const parsed = InspectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Provide a valid public GitHub repository URL.',
        errorCode: 'INVALID_PAYLOAD',
        requestId: res.locals.requestId,
      });
      return;
    }

    const urlCheck = parsePublicGitHubRepositoryUrl(parsed.data.repositoryUrl);
    if (!urlCheck.ok) {
      res.status(400).json({
        error: urlCheck.message,
        errorCode: urlCheck.errorCode,
        requestId: res.locals.requestId,
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await repositoryScanCoordinator.inspectRepository(
        urlCheck.canonicalUrl,
        controller.signal
      );
      res.locals.traceOutcome = 'repo_inspected';
      res.json({ ...result, requestId: res.locals.requestId });
    } catch (err) {
      if (err instanceof GitHubClientError) {
        res.status(statusForGitHubError(err)).json({
          error: err.message,
          errorCode: err.code,
          rateLimit: err.rateLimit,
          requestId: res.locals.requestId,
        });
        return;
      }
      res.status(502).json({
        error: 'Failed to inspect GitHub repository.',
        errorCode: 'INSPECT_FAILED',
        requestId: res.locals.requestId,
      });
    }
  });

  // Start bounded repository scan (idempotent deduplication for identical active scan)
  router.post('/scans', (req, res) => {
    const parsed = StartScanSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid repository scan configuration.',
        errorCode: 'INVALID_PAYLOAD',
        requestId: res.locals.requestId,
      });
      return;
    }

    const urlCheck = parsePublicGitHubRepositoryUrl(parsed.data.repositoryUrl);
    if (!urlCheck.ok) {
      res.status(400).json({
        error: urlCheck.message,
        errorCode: urlCheck.errorCode,
        requestId: res.locals.requestId,
      });
      return;
    }

    try {
      const { job, deduplicated } = repositoryScanCoordinator.startScan({
        repositoryUrl: urlCheck.canonicalUrl,
        branch: parsed.data.branch,
        limits: parsed.data.limits,
        ownerId: parsed.data.ownerId ?? null,
      });
      res.locals.traceOutcome = deduplicated ? 'repo_scan_deduplicated' : 'repo_scan_started';
      res.status(202).json({
        job,
        deduplicated,
        ephemeralNotice:
          'Active scan jobs run in bounded server memory; completed snapshots persist to Firestore for signed-in users.',
        requestId: res.locals.requestId,
      });
    } catch (err) {
      if (err instanceof GitHubClientError) {
        res.status(statusForGitHubError(err)).json({
          error: err.message,
          errorCode: err.code,
          requestId: res.locals.requestId,
        });
        return;
      }
      res.status(500).json({
        error: 'Unable to start repository scan.',
        errorCode: 'SCAN_START_FAILED',
        requestId: res.locals.requestId,
      });
    }
  });

  // List recent ephemeral scan jobs on this server instance
  router.get('/scans', (_req, res) => {
    res.json({
      jobs: repositoryScanCoordinator.listScans(),
      requestId: res.locals.requestId,
    });
  });

  // Poll real scan progress & retrieve completed snapshot
  router.get('/scans/:jobId', (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^scan_[a-zA-Z0-9_-]{4,80}$/.test(jobId)) {
      res.status(400).json({
        error: 'Invalid scan job identifier.',
        errorCode: 'INVALID_JOB_ID',
        requestId: res.locals.requestId,
      });
      return;
    }

    const result = repositoryScanCoordinator.getScan(jobId);
    if (!result) {
      res.status(404).json({
        error: 'Scan job not found (active scan jobs do not persist across server restarts).',
        errorCode: 'JOB_NOT_FOUND',
        requestId: res.locals.requestId,
      });
      return;
    }

    res.json({
      job: result.job,
      snapshot: result.snapshot,
      requestId: res.locals.requestId,
    });
  });

  // Cancel an active repository scan
  router.post('/scans/:jobId/cancel', (req, res) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!/^scan_[a-zA-Z0-9_-]{4,80}$/.test(jobId)) {
      res.status(400).json({
        error: 'Invalid scan job identifier.',
        errorCode: 'INVALID_JOB_ID',
        requestId: res.locals.requestId,
      });
      return;
    }

    const cancelled = repositoryScanCoordinator.cancelScan(jobId);
    if (!cancelled) {
      res.status(404).json({
        error: 'Scan job not found.',
        errorCode: 'JOB_NOT_FOUND',
        requestId: res.locals.requestId,
      });
      return;
    }

    res.locals.traceOutcome = 'repo_scan_cancelled';
    res.json({ job: cancelled, requestId: res.locals.requestId });
  });

  // Safe commit-pinned single-file preview (never returns secrets or HTML-executed content)
  router.post('/file-preview', async (req, res) => {
    const parsed = PreviewFileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid file preview request.',
        errorCode: 'INVALID_PAYLOAD',
        requestId: res.locals.requestId,
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const preview = await repositoryScanCoordinator.previewFileAtCommit({
        repositoryUrl: parsed.data.repositoryUrl,
        commitSha: parsed.data.commitSha,
        filePath: parsed.data.filePath,
        blobSha: parsed.data.blobSha,
        signal: controller.signal,
      });
      res.json({ ...preview, requestId: res.locals.requestId });
    } catch (err) {
      if (err instanceof GitHubClientError) {
        res.status(statusForGitHubError(err)).json({
          error: err.message,
          errorCode: err.code,
          requestId: res.locals.requestId,
        });
        return;
      }
      res.status(502).json({
        error: 'Unable to retrieve commit-pinned file preview.',
        errorCode: 'PREVIEW_FAILED',
        requestId: res.locals.requestId,
      });
    }
  });

  return router;
}
