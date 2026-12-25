# Security

## Report a problem
Please do not write about a weakness in a public issue. Use GitHub's private security advisories
for this repository, and tell us:
- the version or commit
- how to repeat it
- what happens and what should happen

Fixes go into the latest version of the default branch.

## How the site is protected

**Two doors.** The server listens on two ports. Everybody uses 3000. Only on 3001, the owner door,
can shared items be approved, changed or deleted; on 3000 those addresses answer "not found". Which
door a request came through is the port of its connection, not something it can claim.

The owner door has to be opened on purpose. The image keeps it inside the container, and the gate
opens it only for `127.0.0.1` or an IPv4 address of a home network.

The owner door answers only if all of this is true:
- the other side has an address of a home network
- nothing shows that the request passed a proxy or tunnel (`CF-…`, `X-Forwarded-…`, `Via` and others)
- it was opened by a local address or name (`192.168.1.10`, `nas`, `nas.lan`), so that a website cannot
  point its own name at your server and use your browser to get in
- changes come from the owner's own page: same origin, and a header that other sites cannot send

There is no password. Everybody on the home network is the owner.

**Shut in.** The app container has no way to the internet or to the home network. The gate container
forwards bytes to two fixed places and holds no secrets. All containers are read-only, run without
privileges and with small limits.

**Little to attack.** Files are made in the visitor's browser. The server never stores an upload as a
file: it checks the numbers of each outline and writes the SVG itself. Labels, names and colors are
checked against the same rules as in the page, again when a backup is restored.

**One visitor cannot block the others.** Request sizes and rates, the number of connections and the size
of the database are limited, and what one visitor can use is a small part of each: 10 new items an hour
and 20 a day, 10 new synced collections a day, a tenth of the AI requests. For IPv6 a visitor is a whole
/48 network. Uploads that stall end after about 10 seconds, readers that take nothing after 20. Large
answers are sent in small pieces, to a few visitors at a time. Nobody's synced labels are removed to make
room for somebody else's. Someone with many networks can still fill what all visitors share, such as the
review list and the AI requests of the day; the owner door keeps working then.

**The OpenRouter key** stays in the app container. It is sent only to openrouter.ai, over a connection
whose certificate the app checks itself, and is never logged or shown.

**Privacy.** No accounts, cookies or visitor logs. Addresses are kept only in memory, as a keyed hash,
to limit how often someone can share. Icon names sent for AI search words go to a provider that must
not collect data.

## If you run the site
- Send the tunnel to `http://app:3000` and to nothing else.
- Do not forward ports 3000 or 3001 in your router, and never publish 3001 on `0.0.0.0` or an IPv6
  address. Cloudflare tells the site who a visitor is, which the limits need, and keeps very slow
  requests away.
- Whoever controls your Cloudflare account can point the tunnel at anything in your network. Protect
  it with two-factor sign-in.
- Give the OpenRouter key its own small daily limit.
- If a token or key may have leaked, make a new one.
- Keep Docker and the images up to date: `docker compose pull && docker compose up -d`.
