import { getMenu } from "@/lib/catalog";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { requireUser } from "@/lib/users";

export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const user = await requireUser(req);
  const { id } = await params;
  const menu = await getMenu(user, id);
  if (!menu) throw new AppError("NOT_FOUND", `No restaurant with id ${id}.`);
  return json(menu);
});
