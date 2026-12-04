import { createLazyFileRoute } from "@tanstack/react-router";
import { PipelineBoard } from "#/components/pipeline/pipeline-board";

export const Route = createLazyFileRoute("/pipeline/")({
	component: PipelineBoard,
});
