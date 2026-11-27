#!/usr/bin/env bash
# 选择模型供应商、填 API key 到 .env，并实测一次连通性。
# 用法：npm run setup:llm            （菜单选择）
#       npm run setup:qwen           （直接千问北京）
#       bash scripts/set-llm-key.sh deepseek|ark|qwen
# key 只写进 .env（已在 .gitignore），不回显、不进命令行参数、不进 shell 历史。
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE=".env"
[ -f "$ENV_FILE" ] || { cp .env.example "$ENV_FILE"; echo "已从 .env.example 创建 .env"; }
chmod 600 "$ENV_FILE"

# set_var NAME VALUE：有则替换，无则追加。值经环境变量传给 awk，不出现在参数里。
set_var() {
  local tmp; tmp="$(mktemp)"
  NAME="$1" VAL="$2" awk '
    BEGIN { n = ENVIRON["NAME"]; v = ENVIRON["VAL"]; done = 0 }
    $0 ~ "^[[:space:]]*#?[[:space:]]*" n "=" && !done { print n "=" v; done = 1; next }
    { print }
    END { if (!done) print n "=" v }
  ' "$ENV_FILE" > "$tmp"
  cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
}

CHOICE="${1:-}"
if [ -z "$CHOICE" ]; then
  echo "选择用于数据抽取的模型："
  echo "  1) 千问 · 阿里云百炼（北京）          默认 qwen-flash"
  echo "  2) DeepSeek 官方                      默认 deepseek-flash（即 V4.1 Flash，旧名 deepseek-v4-flash）"
  echo "  3) 火山引擎 · 方舟                    豆包 Seed / 方舟上的 DeepSeek，需填 Model ID 或接入点 ep-…"
  printf "输入 1/2/3 [1]："
  read -r n
  case "${n:-1}" in 1) CHOICE=qwen ;; 2) CHOICE=deepseek ;; 3) CHOICE=ark ;; *) echo "无效选项"; exit 1 ;; esac
fi

MODEL_ID=""
case "$CHOICE" in
  qwen|qwen-cn)
    PROVIDER=qwen-cn; VAR=DASHSCOPE_API_KEY_CN; BASE="https://dashscope.aliyuncs.com/compatible-mode/v1"
    TEST_MODEL=qwen-flash; EXTRA='"enable_thinking":false'
    HINT="百炼控制台 → API-KEY，地域：华北2（北京）" ;;
  deepseek)
    PROVIDER=deepseek; VAR=DEEPSEEK_API_KEY; BASE="https://api.deepseek.com"
    TEST_MODEL=deepseek-flash; EXTRA='"thinking":{"type":"disabled"}'
    HINT="platform.deepseek.com → API keys" ;;
  ark|volc|volcengine)
    PROVIDER=ark; VAR=ARK_API_KEY; BASE="https://ark.cn-beijing.volces.com/api/v3"
    EXTRA='"thinking":{"type":"disabled"}'
    HINT="火山方舟控制台 → API Key 管理"
    echo "粘贴方舟的 Model ID 或推理接入点 ID（例如 DeepSeek V4.x Flash 或豆包 Seed mini/lite；在方舟控制台「模型广场」或「在线推理」里复制）："
    IFS= read -r MODEL_ID
    MODEL_ID="$(printf '%s' "$MODEL_ID" | tr -d '[:space:]')"
    [ -n "$MODEL_ID" ] || { echo "方舟需要 Model ID，已退出，.env 未改动。"; exit 1; }
    case "$MODEL_ID" in *[!A-Za-z0-9._:-]*) echo "Model ID 含非法字符，已退出。"; exit 1 ;; esac
    TEST_MODEL="$MODEL_ID" ;;
  *) echo "未知选项：$CHOICE（可用 qwen / deepseek / ark）"; exit 1 ;;
esac

echo "粘贴 API key（$HINT）。输入不会显示："
IFS= read -rs KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
[ -n "$KEY" ] || { echo "没有输入，已退出，.env 未改动。"; exit 1; }

set_var "$VAR" "$KEY"
set_var LLM_PROVIDER "$PROVIDER"
set_var LLM_MODEL "$MODEL_ID"   # 只有方舟需要；切到别家时清空，避免把 ep-… 发给别家
echo "已写入 $VAR，LLM_PROVIDER=$PROVIDER${MODEL_ID:+，LLM_MODEL=$MODEL_ID}（.env，权限 600）。"

echo "测试连通性（$TEST_MODEL，1 个 token，费用可忽略）…"
BODY="{\"model\":\"$TEST_MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}],\"max_tokens\":1,$EXTRA}"
OUT="$(mktemp)"
CODE="$(printf 'header = "Authorization: Bearer %s"\n' "$KEY" \
  | curl -sS -o "$OUT" -w '%{http_code}' -K - \
      -H 'Content-Type: application/json' --max-time 20 \
      -d "$BODY" "$BASE/chat/completions" 2>/dev/null || true)"
CODE="${CODE:-000}"
unset KEY
case "$CODE" in
  200) echo "✅ 可用：$PROVIDER / $TEST_MODEL" ;;
  401|403) echo "❌ key 无效或无权限（HTTP $CODE）。检查 key 和地域后重新运行。"; rm -f "$OUT"; exit 1 ;;
  404) echo "❌ 模型不存在或未开通（HTTP 404）：$TEST_MODEL。$(head -c 200 "$OUT")"; rm -f "$OUT"; exit 1 ;;
  000) echo "⚠️ 连不上 ${BASE%%/api*}（网络/代理）。配置已写入，可稍后用 npm run extract 再试。" ;;
  *) echo "⚠️ HTTP $CODE：$(head -c 300 "$OUT")" ;;
esac
rm -f "$OUT"

echo
echo "下一步（先 dry run 看页面数和预估费用，不会调用模型）："
echo "  npm run extract -- --limit 50"
