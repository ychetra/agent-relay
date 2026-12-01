if (process.argv[2] === 'setup') { console.log('{"ready":true}'); process.exit(0); }
console.error("[codex] Running command: /bin/zsh -lc \"rg -n 'rate limit|429' src/\"");
console.error("[codex] Command completed: /bin/zsh -lc \"rg -n 'rate limit|429' src/\" (exit 0)");
console.error("Codex error: unexpected tool failure");
process.exit(1);
