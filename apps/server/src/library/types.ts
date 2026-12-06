import { type ArtifactType, ArtifactTypeSchema } from "@artifacts/schema";
import { ApiError } from "../http/errors.ts";

export function typeFilter(value: string | undefined): ArtifactType | null | undefined {
  if (value === undefined) return undefined;
  if (value === "untyped") return null;
  const type = ArtifactTypeSchema.safeParse(value);
  if (!type.success) throw new ApiError("invalid", "That artifact type isn't valid.");
  return type.data;
}

export function ofType<T extends { row: { type: ArtifactType | null } }>(
  list: T[],
  value: string | undefined,
): T[] {
  const type = typeFilter(value);
  return type === undefined ? list : list.filter(({ row }) => row.type === type);
}
