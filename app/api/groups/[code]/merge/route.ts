import { mergeGroup } from "@/lib/groups";
import { json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";

/** Host only: pull the group's lines into the host's cart. Nothing is ordered. */
export const POST = route<{ params: Promise<{ code: string }> }>(async (req, { params }) => json(await mergeGroup(await requireUser(req), (await params).code)));
