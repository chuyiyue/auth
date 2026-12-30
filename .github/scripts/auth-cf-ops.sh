#!/usr/bin/env bash
# Read-only inventory, custom-domain move, and old-Worker deletion for the
# auth rename. Prints names, ids, and HTTP codes only. Never prints token or
# secret values, and never deletes a KV namespace.
set -euo pipefail

ACTION="${ACTION:?}"
CONFIRM="${CONFIRM:-}"
ACCOUNT="${CLOUDFLARE_ACCOUNT_ID:?}"
TOKEN="${CLOUDFLARE_API_TOKEN:?}"
EXPECTED_ACCOUNT="22788d96116325ff531105e98c23bc95"
NS="1420cc6568d64b9a8ca71d9adfc96922"
HOST="auth.oonn.me"

if [ "$ACCOUNT" != "$EXPECTED_ACCOUNT" ]; then
    echo "ACCOUNT_MATCH=no"
    exit 1
fi
echo "ACCOUNT_MATCH=yes"

api() {
    local method="$1" path="$2"
    shift 2
    local body
    body="$(curl -sS --max-time 60 -X "$method" \
        -H "Authorization: Bearer ${TOKEN}" \
        -H "Content-Type: application/json" \
        "https://api.cloudflare.com/client/v4${path}" "$@" || true)"
    if [ -z "$body" ]; then
        echo '{"success":false,"errors":[{"code":0,"message":"empty_response"}]}'
        return 0
    fi
    printf '%s' "$body"
}

fail_body() {
    # Errors only. The body is not echoed raw.
    jq -r '"API_FAIL \(.errors // [] | map("\(.code):\(.message)") | join("; "))"' <<<"$1"
}

require_success() {
    local body="$1"
    if [ "$(jq -r '.success' <<<"$body")" != "true" ]; then
        fail_body "$body"
        exit 1
    fi
}

list_script_names() {
    local body names
    body="$(api GET "/accounts/${ACCOUNT}/workers/scripts")"
    require_success "$body"
    names="$(jq -r '[.result[]? | (.id // empty), (.name // empty)] | map(select(length>0)) | unique | .[]' <<<"$body")"
    printf '%s\n' "$names"
}

script_exists() {
    local name="$1" names
    names="$(list_script_names)"
    printf '%s\n' "$names" | grep -Fxq "$name"
}

print_script() {
    local name="$1" settings secrets routes subdomain
    echo "SCRIPT name=${name}"
    settings="$(api GET "/accounts/${ACCOUNT}/workers/scripts/${name}/settings")"
    if [ "$(jq -r '.success' <<<"$settings")" != "true" ]; then
        echo "SETTINGS_FAIL name=${name}"
        fail_body "$settings"
        return
    fi
    jq -r '
        .result.bindings // [] | .[] |
        if .type == "secret_text" or .type == "secret" then
            "BINDING name=\(.name) type=\(.type)"
        elif .type == "kv_namespace" then
            "BINDING name=\(.name) type=\(.type) namespace_id=\(.namespace_id)"
        elif .type == "plain_text" and (.name == "APP_NAME" or .name == "ALLOW_REGISTRATION" or .name == "ADMIN_USERNAME") then
            "BINDING name=\(.name) type=\(.type) text=\(.text)"
        else
            "BINDING name=\(.name) type=\(.type)"
        end
    ' <<<"$settings"
    secrets="$(api GET "/accounts/${ACCOUNT}/workers/scripts/${name}/secrets")"
    if [ "$(jq -r '.success' <<<"$secrets")" = "true" ]; then
        jq -r '.result // [] | .[] | "SECRET name=\(.name) type=\(.type)"' <<<"$secrets"
    else
        echo "SECRETS_FAIL name=${name}"
        fail_body "$secrets"
    fi
    routes="$(api GET "/accounts/${ACCOUNT}/workers/scripts/${name}/routes")"
    if [ "$(jq -r '.success' <<<"$routes")" = "true" ]; then
        local count
        count="$(jq -r '.result | length' <<<"$routes")"
        echo "ROUTES name=${name} count=${count}"
        jq -r '.result // [] | .[] | "ROUTE pattern=\(.pattern) script=\(.script)"' <<<"$routes"
    else
        echo "ROUTES_FAIL name=${name}"
        fail_body "$routes"
    fi
    subdomain="$(api GET "/accounts/${ACCOUNT}/workers/scripts/${name}/subdomain")"
    if [ "$(jq -r '.success' <<<"$subdomain")" = "true" ]; then
        jq -r '"SUBDOMAIN name='"${name}"' enabled=\(.result.enabled) previews=\(.result.previews_enabled // false)"' <<<"$subdomain"
    else
        echo "SUBDOMAIN_FAIL name=${name}"
        fail_body "$subdomain"
    fi
}

print_domains() {
    local body
    body="$(api GET "/accounts/${ACCOUNT}/workers/domains")"
    require_success "$body"
    echo "DOMAINS_BEGIN"
    jq -r '.result // [] | .[] | "DOMAIN hostname=\(.hostname) service=\(.service) environment=\(.environment) zone_name=\(.zone_name) id=\(.id)"' <<<"$body"
    echo "DOMAINS_END"
}

kv_count() {
    local cursor="" count=0 pages=0 body n
    while true; do
        pages=$((pages + 1))
        local path="/accounts/${ACCOUNT}/storage/kv/namespaces/${NS}/keys?per_page=100"
        if [ -n "$cursor" ]; then
            path="${path}&cursor=${cursor}"
        fi
        body="$(api GET "$path")"
        require_success "$body"
        n="$(jq -r '.result | length' <<<"$body")"
        count=$((count + n))
        cursor="$(jq -r '.result_info.cursor // empty' <<<"$body")"
        if [ -z "$cursor" ] || [ "$cursor" = "null" ]; then
            break
        fi
        if [ "$pages" -gt 400 ]; then
            echo "KV_PAGE_CAP=yes" >&2
            break
        fi
    done
    echo "KV namespace=${NS} count=${count} pages=${pages} per_page=100"
}

do_inventory() {
    local names
    names="$(list_script_names)"
    echo "WORKERS_BEGIN"
    printf '%s\n' "$names" | sed 's/^/WORKER /'
    echo "WORKERS_END"
    if printf '%s\n' "$names" | grep -Fxq "auth"; then
        echo "AUTH_WORKER_EXISTS=yes"
    else
        echo "AUTH_WORKER_EXISTS=no"
    fi
    if printf '%s\n' "$names" | grep -Fxq "auth-workers"; then
        echo "OLD_WORKER_EXISTS=yes"
        print_script "auth-workers"
    else
        echo "OLD_WORKER_EXISTS=no"
    fi
    if printf '%s\n' "$names" | grep -Fxq "auth"; then
        print_script "auth"
    fi
    print_domains
    kv_count
    local sub
    sub="$(api GET "/accounts/${ACCOUNT}/workers/subdomain")"
    if [ "$(jq -r '.success' <<<"$sub")" = "true" ]; then
        jq -r '"ACCOUNT_SUBDOMAIN=\(.result.subdomain)"' <<<"$sub"
    else
        echo "ACCOUNT_SUBDOMAIN_FAIL"
        fail_body "$sub"
    fi
}

do_enable_preview() {
    [ "$CONFIRM" = "enable-auth-preview" ] || { echo "CONFIRM_MISMATCH"; exit 1; }
    script_exists "auth" || { echo "AUTH_WORKER_MISSING"; exit 1; }
    local body
    body="$(api POST "/accounts/${ACCOUNT}/workers/scripts/auth/subdomain" --data '{"enabled":true}')"
    require_success "$body"
    jq -r '"PREVIEW enabled=\(.result.enabled)"' <<<"$body"
}

# Move or create the hostname on a Worker. Never deletes a domain. A hostname
# that already points at another Worker needs override_existing_origin.
put_domain() {
    local service="$1" zone_id="$2"
    local payload body
    payload="$(jq -nc --arg h "$HOST" --arg z "$zone_id" --arg s "$service" \
        '{hostname:$h,service:$s,environment:"production",zone_id:$z,zone_name:"oonn.me",enabled:true,previews_enabled:false,override_existing_origin:true}')"
    body="$(api PUT "/accounts/${ACCOUNT}/workers/domains" --data "$payload")"
    if [ "$(jq -r '.success // false' <<<"$body")" != "true" ]; then
        echo "PUT_FAILED service=${service}"
        fail_body "$body"
        return 1
    fi
    jq -r '"AFTER hostname=\(.result.hostname) service=\(.result.service) enabled=\(.result.enabled)"' <<<"$body"
    [ "$(jq -r '.result.service' <<<"$body")" = "$service" ]
}

do_attach() {
    [ "$CONFIRM" = "move-auth-oonn-me" ] || { echo "CONFIRM_MISMATCH"; exit 1; }
    script_exists "auth" || { echo "AUTH_WORKER_MISSING"; exit 1; }
    local domains zone_id service
    domains="$(api GET "/accounts/${ACCOUNT}/workers/domains")"
    require_success "$domains"
    service="$(jq -r --arg h "$HOST" '.result[] | select(.hostname==$h) | .service' <<<"$domains")"
    zone_id="$(jq -r --arg h "$HOST" '
        ([.result[] | select(.hostname==$h) | .zone_id] +
         [.result[] | select(.zone_name=="oonn.me") | .zone_id])
        | map(select(. != null and . != "")) | .[0] // empty
    ' <<<"$domains")"
    echo "BEFORE hostname=${HOST} service=${service:-missing} zone_present=$([ -n "$zone_id" ] && echo yes || echo no)"
    if [ "$service" = "auth" ]; then
        echo "ALREADY_ON_AUTH=yes"
        echo "OUTAGE_MS=0"
        return
    fi
    if [ -z "$zone_id" ]; then
        echo "ZONE_MISSING"
        exit 1
    fi
    local start_ms
    start_ms="$(date +%s%3N)"
    put_domain "auth" "$zone_id" || exit 1
    local code="" i
    for i in $(seq 1 40); do
        code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 "https://${HOST}/api/v1/health" || echo ERR)"
        echo "PROBE ${code}"
        if [ "$code" = "200" ]; then
            break
        fi
        sleep 1
    done
    local end_ms
    end_ms="$(date +%s%3N)"
    echo "OUTAGE_MS=$((end_ms - start_ms))"
    echo "HEALTH_AFTER=${code}"
    [ "$code" = "200" ]
}

do_restore_old() {
    [ "$CONFIRM" = "restore-auth-workers" ] || { echo "CONFIRM_MISMATCH"; exit 1; }
    script_exists "auth-workers" || { echo "OLD_WORKER_MISSING"; exit 1; }
    local domains zone_id
    domains="$(api GET "/accounts/${ACCOUNT}/workers/domains")"
    require_success "$domains"
    zone_id="$(jq -r --arg h "$HOST" '
        ([.result[] | select(.hostname==$h) | .zone_id] +
         [.result[] | select(.zone_name=="oonn.me") | .zone_id])
        | map(select(. != null and . != "")) | .[0] // empty
    ' <<<"$domains")"
    echo "BEFORE service=$(jq -r --arg h "$HOST" '.result[] | select(.hostname==$h) | .service' <<<"$domains")"
    if [ -z "$zone_id" ]; then
        echo "ZONE_MISSING"
        exit 1
    fi
    put_domain "auth-workers" "$zone_id" || { echo "RESTORE_FAILED"; exit 1; }
}

do_delete_old() {
    [ "$CONFIRM" = "delete-auth-workers-only" ] || { echo "CONFIRM_MISMATCH"; exit 1; }
    local domains service health
    domains="$(api GET "/accounts/${ACCOUNT}/workers/domains")"
    require_success "$domains"
    service="$(jq -r --arg h "$HOST" '.result[] | select(.hostname==$h) | .service' <<<"$domains")"
    echo "DOMAIN_SERVICE=${service}"
    if [ "$service" != "auth" ]; then
        echo "REFUSING_DELETE domain_not_on_auth"
        exit 1
    fi
    health="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "https://${HOST}/api/v1/health" || echo ERR)"
    echo "HEALTH_BEFORE_DELETE=${health}"
    if [ "$health" != "200" ]; then
        echo "REFUSING_DELETE health_not_200"
        exit 1
    fi
    echo "KV_BEFORE $(kv_count)"
    script_exists "auth-workers" || { echo "OLD_ALREADY_ABSENT=yes"; exit 0; }
    local body
    body="$(api DELETE "/accounts/${ACCOUNT}/workers/scripts/auth-workers")"
    require_success "$body"
    echo "DELETE_REQUESTED=auth-workers"
    if script_exists "auth-workers"; then
        echo "OLD_STILL_PRESENT=yes"
        exit 1
    fi
    echo "OLD_STILL_PRESENT=no"
    script_exists "auth" || { echo "AUTH_MISSING_AFTER_DELETE"; exit 1; }
    echo "AUTH_STILL_PRESENT=yes"
    domains="$(api GET "/accounts/${ACCOUNT}/workers/domains")"
    require_success "$domains"
    service="$(jq -r --arg h "$HOST" '.result[] | select(.hostname==$h) | .service' <<<"$domains")"
    echo "DOMAIN_SERVICE_AFTER=${service}"
    if [ "$service" != "auth" ]; then
        echo "DOMAIN_MOVED_UNEXPECTEDLY"
        exit 1
    fi
    echo "KV_AFTER $(kv_count)"
    health="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "https://${HOST}/api/v1/health" || echo ERR)"
    echo "HEALTH_AFTER_DELETE=${health}"
}

case "$ACTION" in
    inventory) do_inventory ;;
    enable-preview) do_enable_preview ;;
    attach) do_attach ;;
    delete-old) do_delete_old ;;
    restore-old) do_restore_old ;;
    *) echo "UNKNOWN_ACTION"; exit 1 ;;
esac
echo "CF_OPS_OK action=${ACTION}"
