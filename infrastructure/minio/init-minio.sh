#!/bin/sh
set -eu

ENDPOINT="${MINIO_ENDPOINT:-http://minio:9000}"

echo "Waiting for MinIO at ${ENDPOINT}..."
i=0
until curl -fsS "${ENDPOINT}/minio/health/live" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 30 ]; then
    echo "Timed out waiting for MinIO live health." >&2
    exit 1
  fi
  sleep 2
done

mc alias set local "${ENDPOINT}" "${MINIO_ROOT_USER}" "${MINIO_ROOT_PASSWORD}"

# 1. Create private buckets (--with-lock required on rrjp-docs-evidence)
mc mb --ignore-existing local/rrjp-staging
mc mb --ignore-existing local/rrjp-media-vault
mc mb --ignore-existing --with-lock local/rrjp-docs-evidence

# 2. Enforce private anonymous policy ("none") and object versioning on all buckets
mc anonymous set none local/rrjp-staging
mc anonymous set none local/rrjp-media-vault
mc anonymous set none local/rrjp-docs-evidence

mc version enable local/rrjp-staging
mc version enable local/rrjp-media-vault
mc version enable local/rrjp-docs-evidence

# 3. Staging lifecycle authority:
# Application-managed UploadSession reaper -> capability expiry -> multipart abort ->
# object_keys reference-count check -> ObjectDeletionJob is intentionally authoritative.
# Do NOT configure blind bucket ILM rules that could bypass DB registry, active capabilities,
# multipart cleanup, or Legal Hold checks.
if mc ilm rule ls local/rrjp-staging >/dev/null 2>&1; then
  echo "Staging cleanup mode: REMOVING unexpected legacy ILM rule to preserve application-authoritative cleanup."
  mc ilm rule rm --all --force local/rrjp-staging
fi
echo "Staging cleanup mode: APPLICATION_AUTHORITATIVE_UPLOAD_REAPER (no bucket ILM rule; UploadSession reaper + ObjectDeletionJob govern lifecycle)."

# 4. Fail-closed verification of required bucket privacy, versioning, and Object Lock
verify_bucket() {
  bucket="$1"
  require_lock="$2"
  stat_json="$(mc stat --json "local/${bucket}")"

  if ! echo "${stat_json}" | grep -q '"Versioning":{"status":"Enabled"'; then
    echo "ERROR: Required versioning is NOT enabled on bucket ${bucket}." >&2
    exit 1
  fi

  if ! echo "${stat_json}" | grep -q '"Policy":{"type":"none"'; then
    echo "ERROR: Bucket ${bucket} anonymous policy is NOT none (private)." >&2
    exit 1
  fi

  if [ "${require_lock}" = "true" ] && ! echo "${stat_json}" | grep -q '"ObjectLock":{"enabled":"Enabled"'; then
    echo "ERROR: Required Object Lock is NOT enabled on bucket ${bucket}." >&2
    exit 1
  fi
}

verify_bucket "rrjp-staging" "false"
verify_bucket "rrjp-media-vault" "false"
verify_bucket "rrjp-docs-evidence" "true"

# 5. Provision least-privilege policies and service users idempotently without swallowing real errors
upsert_service_account() {
  policy_name="$1"
  policy_file="$2"
  access_key="$3"
  secret_key="$4"

  mc admin policy create local "${policy_name}" "${policy_file}"
  if ! mc admin user info local "${access_key}" >/dev/null 2>&1; then
    mc admin user add local "${access_key}" "${secret_key}"
  fi
  mc admin policy attach local "${policy_name}" --user "${access_key}"
}

upsert_service_account "rrjp-upload-signer" "/policies/upload-signer.json" "${S3_UPLOAD_ACCESS_KEY}" "${S3_UPLOAD_SECRET_KEY}"
upsert_service_account "rrjp-runtime-reader" "/policies/runtime-reader.json" "${S3_RUNTIME_ACCESS_KEY}" "${S3_RUNTIME_SECRET_KEY}"
upsert_service_account "rrjp-processor" "/policies/processor.json" "${S3_PROCESSOR_ACCESS_KEY}" "${S3_PROCESSOR_SECRET_KEY}"
upsert_service_account "rrjp-legal-hold-sync" "/policies/legal-hold-sync.json" "${S3_LEGAL_HOLD_ACCESS_KEY}" "${S3_LEGAL_HOLD_SECRET_KEY}"
upsert_service_account "rrjp-deletion-reconciler" "/policies/deletion-reconciler.json" "${S3_DELETION_ACCESS_KEY}" "${S3_DELETION_SECRET_KEY}"

echo "MinIO buckets, versioning, Object Lock, authoritative staging reaper mode, and least-privilege IAM accounts verified."
