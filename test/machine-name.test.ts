import { describe, expect, it } from "vitest";
import { parse } from "../src/cli.js";
import { type MachineNameSources, machineName } from "../src/connect/index.js";

function sources(over: Partial<MachineNameSources>): MachineNameSources {
  return {
    computerName: () => undefined,
    hostname: () => "",
    username: () => undefined,
    ...over,
  };
}

describe("the machine name", () => {
  it("prefers the name the owner gave the machine", () => {
    expect(
      machineName(
        sources({
          computerName: () => "dodo’s MacBook Pro\n",
          hostname: () => "dodos-MacBook-Pro.local",
        }),
      ),
    ).toBe("dodo’s MacBook Pro");
  });

  it("is the hostname without .local when there is no given name", () => {
    expect(machineName(sources({ hostname: () => "build-box.local" }))).toBe("build-box");
  });

  it("never shows a DHCP hostname built from a MAC address", () => {
    const name = machineName(
      sources({ hostname: () => "Unknown_76:45:47:2e:54:09", username: () => "dodo" }),
    );
    expect(name).toBe("dodo's machine");
    expect(
      machineName(sources({ computerName: () => "Unknown_76-45-47-2E-54-09" })),
    ).toBe("this machine");
  });

  it("skips an empty given name and localhost", () => {
    expect(
      machineName(sources({ computerName: () => "  ", hostname: () => "localhost" })),
    ).toBe("this machine");
  });

  it("is never a MAC address on this machine", () => {
    expect(parse([]).machine).not.toMatch(/(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i);
    expect(parse([]).machine).not.toBe("");
  });

  it("is what --machine names", () => {
    expect(parse(["--machine", "ci runner"]).machine).toBe("ci runner");
  });
});
