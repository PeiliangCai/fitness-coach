#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '远程后端启动失败：%s\n' "$1" >&2
  exit "${2:-2}"
}

if [[ $# == 3 && $1 == --from-uv ]]; then
  [[ ${FITNESS_REMOTE_DEFAULTS_READY-} == 1 ]] || fail '未加载启动配置，请直接运行 run-remote.sh。'
  [[ ${FITNESS_MODE-} == production ]] || fail '此入口只启动 production 服务。'
  [[ ${FITNESS_HOST-} == 127.0.0.1 ]] || fail '此入口只监听 127.0.0.1。'
  [[ -n ${FITNESS_DB_PATH-} ]] || fail '请提供持久的 SQLite 路径。'

  fitness_db_location=$(realpath -m -- "${FITNESS_DB_PATH/#\~/$HOME}")
  if [[ $fitness_db_location == "$(realpath -m -- data/development.sqlite3)" ]]; then
    fail '远程后端须使用独立的 SQLite 数据库。'
  fi
  if [[ $FITNESS_DB_PATH == "$FITNESS_REMOTE_DEFAULT_DATABASE" ]]; then
    fitness_remote_data=${FITNESS_DB_PATH%/*}
    [[ ! -L $fitness_remote_data && ! -L $FITNESS_DB_PATH ]] || fail '默认远程数据路径须为专用目录和文件。'
    mkdir -p -- "$fitness_remote_data"
    chmod 700 -- "$fitness_remote_data"
    [[ $(stat -c '%a' -- "$fitness_remote_data") == 700 ]] || fail '请使用支持私有权限的 Linux 目录。'
  fi

  exec python -m fitness_server.remote_launcher "$2" "$3"
fi

[[ $# == 0 || $1 == --feedback ]] || fail '运行 bash run-remote.sh。查阅反馈请加 --feedback。'
fitness_uv=$(type -P uv || true)
if [[ -z $fitness_uv && -x ${HOME:?}/.local/bin/uv ]]; then
  fitness_uv="$HOME/.local/bin/uv"
fi
[[ -n $fitness_uv ]] || fail 'WSL 的 PATH 和 ~/.local/bin 中均找不到 uv。' 127
fitness_uv=$(realpath -- "$fitness_uv")
fitness_launcher=$(realpath -- "${BASH_SOURCE[0]}")
cd -- "${fitness_launcher%/*}"

export FITNESS_REMOTE_DEFAULT_DATABASE="${XDG_DATA_HOME:-$HOME/.local/share}/fitness-coach/remote/production.sqlite3"
unset FITNESS_REMOTE_DEFAULTS_READY
exec {fitness_defaults_fd}<<'DOTENV'
FITNESS_REMOTE_DEFAULTS_READY=1
FITNESS_MODE=production
FITNESS_HOST=127.0.0.1
FITNESS_PORT=8010
FITNESS_DB_PATH="${FITNESS_REMOTE_DEFAULT_DATABASE}"
DOTENV

# A dotenv parser warning can contain part of a setting's value.
fitness_uv_args=(--quiet run --locked)
[[ ! -f .env ]] || fitness_uv_args+=(--env-file .env)
# Keep provider settings from .env, and give this launcher its own binding and database defaults.
fitness_uv_args+=(--env-file "/proc/self/fd/$fitness_defaults_fd")
[[ ! -f .env.remote ]] || fitness_uv_args+=(--env-file .env.remote)

if [[ ${1-} == --feedback ]]; then
  shift
  exec "$fitness_uv" "${fitness_uv_args[@]}" --no-sync python -m fitness_server.feedback.read "$@"
fi

# Keep the startup lock on the Linux filesystem and share it with the uv child.
fitness_lock_dir="/tmp/fitness-coach-remote-$EUID"
mkdir -p -m 700 -- "$fitness_lock_dir"
[[ ! -L $fitness_lock_dir && -O $fitness_lock_dir && $(stat -c '%a' -- "$fitness_lock_dir") == 700 ]] || fail '启动锁目录须为当前用户的私有目录。'
fitness_project_key=$(stat -c '%d-%i' -- .)
exec {fitness_lock_fd}<>"$fitness_lock_dir/$fitness_project_key"
flock -n "$fitness_lock_fd" || fail '已有日常后端启动请求正在处理，请稍后重试。'
read -r fitness_request_stat < /proc/self/stat
read -ra fitness_request_fields <<< "${fitness_request_stat##*) }"

exec "$fitness_uv" "${fitness_uv_args[@]}" bash "$fitness_launcher" --from-uv "$fitness_lock_fd" "${fitness_request_fields[19]}"
