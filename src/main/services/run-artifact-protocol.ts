import { net, protocol } from "electron";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseRunArtifactUrl, RUN_ARTIFACT_PROTOCOL } from "../../shared/run-artifacts";
import type { RunArtifactService } from "./run-artifacts";

const VISUAL_ARTIFACT_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);

function notFoundResponse(): Response {
  return new Response(null, { status: 404 });
}

export function createRunArtifactProtocolHandler(runArtifacts: RunArtifactService) {
  return async (request: Request): Promise<Response> => {
    const target = parseRunArtifactUrl(request.url);
    if (!target) {
      return notFoundResponse();
    }

    const artifact = await runArtifacts.resolve(target.runId, target.artifactId);
    if (!artifact || artifact.isDirectory || !VISUAL_ARTIFACT_EXTENSIONS.has(extname(artifact.path).toLowerCase())) {
      return notFoundResponse();
    }

    try {
      return await net.fetch(pathToFileURL(artifact.path).toString());
    } catch {
      return notFoundResponse();
    }
  };
}

export function registerRunArtifactProtocol(runArtifacts: RunArtifactService): void {
  protocol.handle(RUN_ARTIFACT_PROTOCOL, createRunArtifactProtocolHandler(runArtifacts));
}
