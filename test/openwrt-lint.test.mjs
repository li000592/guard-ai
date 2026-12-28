import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runOpenWrtLint } from "../src/openwrt-lint.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("openwrt-lint catches missing -Werror, system()/popen(), direct /etc/config writes, and retained uci cmd", () => {
  const dir = makeTemp("gai-openwrt-");
  fs.mkdirSync(path.join(dir, "services", "mqtt-uci-cpp", "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "services", "other-app", "src"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "services", "other-app", "CMakeLists.txt"),
    "cmake_minimum_required(VERSION 3.20)\nadd_executable(other src/main.cpp)\n",
  );
  fs.writeFileSync(
    path.join(dir, "services", "other-app", "src", "main.cpp"),
    [
      '#include <cstdlib>',
      '#include <fstream>',
      'void f() {',
      '  std::system("reload_config");',
      '  std::ofstream out("/etc/config/network");',
      '  mosquitto_publish(m, nullptr, "aircraft/uci/cmd/network/lan", 4, "{}", 1, true);',
      '}',
      '',
    ].join("\n"),
  );

  // Writer itself is allowed to touch /etc/config/
  fs.writeFileSync(
    path.join(dir, "services", "mqtt-uci-cpp", "CMakeLists.txt"),
    "cmake_minimum_required(VERSION 3.20)\nadd_executable(writer src/main.cpp)\ntarget_compile_options(writer PRIVATE -Wall -Wextra -Werror)\n",
  );
  fs.writeFileSync(
    path.join(dir, "services", "mqtt-uci-cpp", "src", "main.cpp"),
    '#include <fstream>\nvoid save() { std::ofstream out("/etc/config/system"); }\n',
  );

  const res = runOpenWrtLint(dir);
  assert.equal(res.skipped, false);
  assert.equal(res.exitCode, 1);

  const rules = new Set(res.findings.map((f) => f.rule));
  assert.ok(rules.has("openwrt/cmake-missing-werror"), res.text);
  assert.ok(rules.has("openwrt/no-system-or-popen"), res.text);
  assert.ok(rules.has("openwrt/no-direct-uci-write-outside-writer"), res.text);
  assert.ok(rules.has("openwrt/no-retained-uci-cmd"), res.text);

  // Writer itself must NOT be flagged for direct /etc/config write
  assert.equal(
    res.findings.some(
      (f) => f.rule === "openwrt/no-direct-uci-write-outside-writer" && f.file.includes("mqtt-uci-cpp"),
    ),
    false,
  );
});

test("openwrt-lint skips non-OpenWrt repos unless forced", () => {
  const dir = makeTemp("gai-non-ow-");
  fs.writeFileSync(path.join(dir, "index.js"), "console.log(1);\n");
  const res = runOpenWrtLint(dir);
  assert.equal(res.skipped, true);
  assert.equal(res.exitCode, 0);
});
