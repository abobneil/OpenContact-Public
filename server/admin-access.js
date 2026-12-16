import { z } from "zod";
import { Problem } from "./config.js";

const base = "https://graph.microsoft.com/v1.0";
const fields = {
  user: "id,displayName,userPrincipalName,accountEnabled,userType",
  group: "id,displayName,securityEnabled",
};
const eligible = (u) => u.accountEnabled === true && u.userType === "Member";
const publicEntry = (type, item) => ({
  type,
  id: z.guid().parse(item.id),
  name: z.string().min(1).parse(item.displayName),
  ...(type === "user" && { login: z.string().parse(item.userPrincipalName) }),
});

export function adminDirectory(get, pages) {
  async function lookup(type, id) {
    const entry = await get(
      base +
        "/" +
        type +
        "s/" +
        z.guid().parse(id) +
        "?$select=" +
        fields[type],
    );
    if (
      entry.id !== id ||
      !(type === "user" ? eligible(entry) : entry.securityEnabled === true)
    )
      throw new Problem(
        "Select an enabled member account or a security group.",
        403,
      );
    return entry;
  }
  async function members(id) {
    return pages(
      base +
        "/groups/" +
        z.guid().parse(id) +
        "/members/microsoft.graph.user?$count=true&$select=id,accountEnabled,userType&$top=999",
      get,
    );
  }
  return {
    async search(type, query) {
      z.enum(["user", "group"]).parse(type);
      const value = z
        .string()
        .trim()
        .min(2)
        .max(100)
        .parse(query)
        .replaceAll("'", "''");
      const filter =
        "startsWith(displayName,'" +
        value +
        "')" +
        (type === "user"
          ? " or startsWith(userPrincipalName,'" + value + "')"
          : "");
      const data = await get(
        base +
          "/" +
          type +
          "s?" +
          new URLSearchParams({
            $filter: filter,
            $select: fields[type],
            $top: "40",
            $count: "true",
          }),
      );
      return data.value
        .filter((item) =>
          type === "user" ? eligible(item) : item.securityEnabled === true,
        )
        .slice(0, 20)
        .map((item) => publicEntry(type, item));
    },
    async select(type, id) {
      z.enum(["user", "group"]).parse(type);
      const entry = await lookup(type, id);
      if (type === "group" && !(await members(id)).some(eligible))
        throw new Problem(
          "Choose a group with at least one enabled direct member.",
        );
      return publicEntry(type, entry);
    },
    async permits(admin, oid) {
      if (!admin || (admin.type === "user" && admin.id !== oid)) return false;
      await lookup("user", oid);
      if (admin.type === "user") return true;
      if (admin.type !== "group") return false;
      await lookup("group", admin.id);
      return (await members(admin.id)).some((m) => m.id === oid && eligible(m));
    },
  };
}
