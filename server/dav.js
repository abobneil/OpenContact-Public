import express from "express";
import { rateLimit } from "express-rate-limit";
import { timingSafeEqual } from "node:crypto";
import { one, rows } from "./db.js";
import { Problem, digest } from "./config.js";
import { parse, xml } from "./xml.js";
import { collection } from "./vcard.js";

const dav = "DAV:",
  carddav = "urn:ietf:params:xml:ns:carddav";
const namespaces =
  'xmlns:D="DAV:" xmlns:C="' +
  carddav +
  '" xmlns:CS="http://calendarserver.org/ns/"';
const children = (node) =>
  Array.from(node?.childNodes || []).filter((n) => n.nodeType === 1);
const child = (node, key) => children(node).find((n) => n.localName === key);
const href = (path) => "<D:href>" + xml(path) + "</D:href>";
const missing = (path) =>
  "<D:response>" +
  href(path) +
  "<D:status>HTTP/1.1 404 Not Found</D:status></D:response>";
const body = (res, status, data) =>
  res
    .status(status)
    .type("application/xml")
    .send('<?xml version="1.0" encoding="utf-8"?>' + data);
function propstat(list, status) {
  return list.length
    ? "<D:propstat><D:prop>" +
        list.join("") +
        "</D:prop><D:status>HTTP/1.1 " +
        status +
        "</D:status></D:propstat>"
    : "";
}
function properties(path, values, request) {
  const requested = children(child(request, "prop"));
  const names = child(request, "propname");
  const good = [],
    bad = [];
  for (const [key, value] of Object.entries(values)) {
    const [ns, local] = key.split(":");
    if (
      requested.length
        ? !requested.some(
            (n) =>
              n.localName === local &&
              n.namespaceURI ===
                { D: dav, C: carddav, CS: "http://calendarserver.org/ns/" }[ns],
          )
        : local === "address-data" && !names
    )
      continue;
    good.push("<" + key + ">" + (names ? "" : value) + "</" + key + ">");
  }
  for (const n of requested) {
    const ns = {
      [dav]: "D",
      [carddav]: "C",
      "http://calendarserver.org/ns/": "CS",
    }[n.namespaceURI];
    if (!Object.hasOwn(values, ns + ":" + n.localName))
      bad.push(
        "<" + n.localName + ' xmlns="' + xml(n.namespaceURI || "") + '"/>',
      );
  }
  return (
    "<D:response>" +
    href(path) +
    propstat(good, "200 OK") +
    propstat(bad, "404 Not Found") +
    "</D:response>"
  );
}
function queryMatch(card, filter) {
  if (!filter) return true;
  const filters = children(filter);
  if (!filters.length) return true;
  if (filters.length > 32 || filter.textContent.length > 2048)
    throw new Problem("Filter too large.", 413);
  const lines = card.text.replaceAll("\r\n ", "").split("\r\n");
  const results = filters.map((f) => {
    if (f.localName !== "prop-filter" || child(f, "param-filter"))
      throw new Problem("Unsupported addressbook filter.", 403);
    const values = lines
      .filter(
        (l) => l.split(/[;:]/, 1)[0] === f.getAttribute("name")?.toUpperCase(),
      )
      .map((l) => l.slice(l.indexOf(":") + 1));
    if (child(f, "is-not-defined")) return !values.length;
    const match = child(f, "text-match");
    if (!match) return !!values.length;
    const term = match.textContent.toLowerCase();
    const hit = values.some((x) => {
      const v = x.toLowerCase();
      switch (match.getAttribute("match-type")) {
        case "equals":
          return v === term;
        case "starts-with":
          return v.startsWith(term);
        case "ends-with":
          return v.endsWith(term);
        default:
          return v.includes(term);
      }
    });
    return match.getAttribute("negate-condition") === "yes" ? !hit : hit;
  });
  return filter.getAttribute("test") === "allof"
    ? results.every(Boolean)
    : results.some(Boolean);
}
const methods = "OPTIONS, PROPFIND, REPORT, GET, HEAD";
export function cardDAV(app, db, config) {
  app.all("/.well-known/carddav", (req, res) =>
    res.set("Cache-Control", "no-store").redirect(301, "/dav/"),
  );
  const route = express.Router();
  // Cache rendering, never eligibility. A book version change or a different
  // combination of grant IDs produces a new key before any bytes are served.
  const views = new Map();
  async function renderBooks(books) {
    const key = JSON.stringify(books);
    if (views.has(key)) return views.get(key);
    const pending = (async () => {
      const snapshots = await rows(
        db,
        "SELECT id,version,contacts FROM books WHERE id=ANY($1::uuid[]) ORDER BY refreshed DESC,id",
        [books.map((b) => b.id)],
      );
      if (
        snapshots.length !== books.length ||
        snapshots.some(
          (s, i) => s.version !== books[i].version || s.id !== books[i].id,
        )
      )
        throw new Problem("Publication changed. Retry.", 503);
      const cards = collection(snapshots);
      const entries = Object.fromEntries(
        [...cards].map(([file, c]) => [file, c.etag]),
      );
      return { cards, entries, revision: digest(JSON.stringify(entries)) };
    })();
    if (views.size >= 12) views.delete(views.keys().next().value);
    views.set(key, pending);
    try {
      return await pending;
    } catch (e) {
      views.delete(key);
      throw e;
    }
  }
  app.use("/dav", route);
  route.use((req, res, next) => {
    res.set({
      DAV: "1, 3, addressbook, sync-collection",
      Allow: methods,
      "Cache-Control": "private, no-store",
      Vary: "Authorization",
    });
    if (req.method === "OPTIONS") return res.sendStatus(204);
    if (!methods.split(", ").includes(req.method)) return res.sendStatus(405);
    next();
  });
  route.use(
    rateLimit({
      windowMs: 60000,
      limit: 120,
      skipSuccessfulRequests: true,
      legacyHeaders: false,
      standardHeaders: true,
    }),
  );
  route.use(async (req, res, next) => {
    const challenge = () =>
      res
        .set("WWW-Authenticate", 'Basic realm="OpenContact", charset="UTF-8"')
        .sendStatus(401);
    const basic = /^Basic ([a-zA-Z0-9+/=]+)$/i.exec(
      req.headers.authorization || "",
    );
    if (!basic) return challenge();
    const pair = Buffer.from(basic[1], "base64").toString();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[\w-]{43}$/.test(pair))
      return challenge();
    const [account, secret] = pair.split(":");
    const device = await one(
      db,
      "SELECT id,verifier FROM devices WHERE account=$1 AND NOT blocked AND verifier IS NOT NULL",
      [account],
    );
    if (
      !device ||
      !timingSafeEqual(
        Buffer.from(device.verifier),
        Buffer.from(digest(secret)),
      )
    )
      return challenge();
    req.device = { id: device.id, account };
    next();
  });
  route.use(
    rateLimit({
      windowMs: 60000,
      limit: 240,
      skip: (req) => !["PROPFIND", "REPORT"].includes(req.method),
      keyGenerator: (req) => req.device.account,
      legacyHeaders: false,
    }),
  );
  route.use(express.text({ type: () => true, limit: "1mb", inflate: false }));
  route.use(async (req, res) => {
    const { account, id } = req.device;
    // Recheck authorization *after* reading the body. A device can be
    // revoked, rotated or expire while a request is in transit.
    const books = await rows(
      db,
      `SELECT id,version FROM books WHERE id IN (
        SELECT g.book FROM device_grants g JOIN devices d ON g.device=d.id
        WHERE d.id=$1 AND d.account=$2 AND NOT d.blocked AND d.verifier IS NOT NULL
        AND g.checked>now()-interval '24 hours') ORDER BY refreshed DESC,id`,
      [id, account],
    );
    if (!books.length) return res.sendStatus(403);
    const root = "/dav/",
      principal = root + "principals/" + account + "/",
      home = root + "books/" + account + "/",
      book = home + "contacts/";
    let path = "/dav" + req.path;
    if (!path.endsWith("/") && !path.endsWith(".vcf")) path += "/";
    const isFile = path.startsWith(book) && path.endsWith(".vcf");
    if (![root, principal, home, book].includes(path) && !isFile)
      return res.sendStatus(404);
    if (req.get("Depth") === "infinity") return res.sendStatus(403);
    const request = req.body?.length ? parse(req.body) : null;
    const props = children(child(request, "prop"));
    if (
      props.length > 64 ||
      props.some(
        (n) => n.localName.length > 128 || n.namespaceURI?.length > 256,
      ) ||
      props.reduce(
        (total, n) =>
          total + n.localName.length + (n.namespaceURI?.length || 0),
        0,
      ) > 4096
    )
      throw new Problem("Property request too large.", 413);
    const filterNode = child(request, "filter");
    if (filterNode && filterNode.toString().length > 8192)
      throw new Problem("Filter too large.", 413);
    const report = req.method === "REPORT";
    const kind = request?.localName;
    if (
      report &&
      (path !== book ||
        ![
          "sync-collection",
          "addressbook-query",
          "addressbook-multiget",
        ].includes(kind))
    )
      return res.sendStatus(403);
    let cards = new Map(),
      token,
      entries,
      revision;
    if (isFile || path === book || path === home) {
      const view = await renderBooks(books);
      cards = view.cards;
      entries = view.entries;
      revision = view.revision;
      token = "urn:opencontact:" + digest(account + view.revision);
    }
    if (isFile && !cards.has(path.slice(book.length)))
      return res.sendStatus(404);
    await db.query(
      "UPDATE devices SET last_read=now() WHERE id=$1 AND account=$2 AND (last_read IS NULL OR last_read<now()-interval '1 minute')",
      [id, account],
    );
    if (req.method === "GET" || req.method === "HEAD") {
      if (!isFile) return res.sendStatus(405);
      const item = cards.get(path.slice(book.length));
      res.set({ "Content-Type": "text/vcard; charset=utf-8", ETag: item.etag });
      if (req.fresh) return res.status(304).end();
      return res.send(item.text);
    }
    const base = {
      "D:current-user-principal": href(principal),
      "D:principal-URL": href(principal),
      "C:addressbook-home-set": href(home),
      "D:owner": href(principal),
      "D:current-user-privilege-set": "<D:privilege><D:read/></D:privilege>",
    };
    const result = [];
    let bytes = 0;
    function append(fragment) {
      bytes += Buffer.byteLength(fragment);
      if (bytes > 32 * 1024 * 1024)
        throw new Problem(
          "CardDAV result too large. Request fewer contacts or properties.",
          507,
        );
      result.push(fragment);
    }
    const fileResponse = (file) => {
      const c = cards.get(file);
      if (!c) return missing(book + file);
      return properties(
        book + file,
        {
          ...base,
          "D:resourcetype": "",
          "D:getetag": xml(c.etag),
          "D:getcontenttype": "text/vcard; charset=utf-8",
          "D:getcontentlength": Buffer.byteLength(c.text),
          "C:address-data": xml(c.text),
        },
        request,
      );
    };
    const folder = (p) => {
      const props = {
        ...base,
        "D:displayname": "OpenContact",
        "D:resourcetype":
          "<D:collection/>" +
          (p === principal
            ? "<D:principal/>"
            : p === book
              ? "<C:addressbook/>"
              : ""),
      };
      if (p === book)
        Object.assign(props, {
          "CS:getctag": token,
          "D:sync-token": token,
          "C:supported-address-data":
            '<C:address-data-type content-type="text/vcard" version="3.0"/>',
          "D:supported-report-set": [
            "C:addressbook-query",
            "C:addressbook-multiget",
            "D:sync-collection",
          ]
            .map(
              (t) =>
                "<D:supported-report><D:report><" +
                t +
                "/></D:report></D:supported-report>",
            )
            .join(""),
        });
      return properties(p, props, request);
    };
    if (!report) {
      append(isFile ? fileResponse(path.slice(book.length)) : folder(path));
      if (req.get("Depth") === "1") {
        if (path === home) append(folder(book));
        if (path === book)
          for (const file of cards.keys()) append(fileResponse(file));
      }
    } else if (kind === "sync-collection") {
      const former = child(request, "sync-token")?.textContent.trim();
      let before = {};
      if (former) {
        const history =
          former === token
            ? { entries }
            : await one(
                db,
                "SELECT entries FROM dav_history JOIN dav_versions USING(revision) WHERE account=$1 AND token=$2",
                [account, former],
              );
        if (!history && former !== token)
          return body(
            res,
            403,
            '<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>',
          );
        before = history?.entries || entries;
      }
      if (before !== entries)
        for (const [file, tag] of Object.entries(entries))
          if (before[file] !== tag) append(fileResponse(file));
      if (before !== entries)
        for (const file of Object.keys(before))
          if (!entries[file]) append(missing(book + file));
      append("<D:sync-token>" + token + "</D:sync-token>");
    } else if (kind === "addressbook-multiget") {
      const seen = new Set();
      for (const node of children(request).filter(
        (n) => n.localName === "href",
      )) {
        let url;
        try {
          url = new URL(node.textContent.trim(), config.origin + book);
        } catch {
          throw new Problem("Invalid CardDAV path.");
        }
        if (url.origin !== config.origin || !url.pathname.startsWith(book))
          return res.sendStatus(403);
        const file = url.pathname.slice(book.length);
        if (!seen.has(file)) append(fileResponse(file));
        seen.add(file);
      }
    } else {
      const filter = child(request, "filter");
      for (const [file, c] of cards)
        if (queryMatch(c, filter)) append(fileResponse(file));
    }
    if (
      token &&
      !isFile &&
      !(await one(
        db,
        "SELECT 1 FROM dav_history WHERE account=$1 AND token=$2",
        [account, token],
      ))
    ) {
      // A single shared ETag map serves every identical view. Tokens are still
      // account-bound, and only disclose removals from that account's history.
      await db.transaction(async (tx) => {
        if (
          !(await one(
            tx,
            "SELECT 1 FROM dav_versions WHERE revision=$1 FOR KEY SHARE",
            [revision],
          ))
        ) {
          await tx.query(
            "INSERT INTO dav_versions(revision,entries) VALUES($1,$2) ON CONFLICT DO NOTHING",
            [revision, JSON.stringify(entries)],
          );
        }
        await tx.query(
          "INSERT INTO dav_history(account,token,revision) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
          [account, token, revision],
        );
      });
    }
    return body(
      res,
      207,
      "<D:multistatus " +
        namespaces +
        ">" +
        result.join("") +
        "</D:multistatus>",
    );
  });
}
