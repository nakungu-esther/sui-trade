import { NextResponse, type NextRequest } from "next/server";
import { homeHref, loginHref } from "@/lib/redirects";
import { routeAccess } from "@/lib/route-access";
import { checkSession, CSRF_COOKIE, SESSION_COOKIE } from "@/lib/session-check";

/**
 * Server-side page protection (Next.js 16 Proxy, formerly Middleware).
 *
 * - Protected pages: a visitor without a valid session is redirected to /login?next=<path>
 *   before anything renders. A stale or revoked cookie is cleared on the way.
 * - /login and /register: a signed-in user is sent to /home, which picks their workspace.
 * - Public pages, /api and static files are not touched.
 *
 * This only decides which pages render. Every piece of data still comes from the API, which
 * checks the session and permissions on each request whatever this file does.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const access = routeAccess(pathname);
  if (access === "public") return NextResponse.next();

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const state = token === undefined ? "signed-out" : await checkSession(token);

  if (access === "guest-only") {
    if (state === "signed-in") {
      return redirect(request, homeHref(request.nextUrl.searchParams.get("next")));
    }
    const response = NextResponse.next();
    if (token !== undefined && state === "signed-out") clearSessionCookies(request, response);
    return response;
  }

  if (state === "signed-in") return NextResponse.next();

  if (state === "unavailable") {
    // Fail closed: the session could not be checked, so the page is not served.
    return new NextResponse("SuiTrade is temporarily unavailable. Try again in a moment.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "retry-after": "5" },
    });
  }

  const response = redirect(request, loginHref(`${pathname}${search}`));
  if (token !== undefined) clearSessionCookies(request, response);
  return response;
}

/** Same-origin redirect. The target is always one of our own paths, built by homeHref or loginHref. */
function redirect(request: NextRequest, target: string): NextResponse {
  const url = request.nextUrl.clone();
  const parsed = new URL(target, url.origin);
  url.pathname = parsed.pathname;
  url.search = parsed.search;
  url.hash = "";
  const response = NextResponse.redirect(url, 307);
  response.headers.set("cache-control", "no-store");
  return response;
}

function clearSessionCookies(request: NextRequest, response: NextResponse): void {
  const secure = request.nextUrl.protocol === "https:";
  response.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure });
  response.cookies.set(CSRF_COOKIE, "", { path: "/", maxAge: 0, httpOnly: false, sameSite: "lax", secure });
}

export const config = {
  // Everything except the API proxy, Next.js internals and files with an extension (icons, images, robots.txt).
  matcher: ["/((?!api/|_next/static|_next/image|_next/data|favicon\\.ico|.*\\.[A-Za-z0-9]{2,5}$).*)"],
};
