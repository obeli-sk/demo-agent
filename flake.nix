{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    obelisk = {
      url = "github:obeli-sk/obelisk/v0.43.0-rc.23";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-utils.follows = "flake-utils";
      };
    };
    # `obelisknet-local serve` provides the session database and the LLM integration
    # (`just serve`, e2e).
    obelisknet-local = {
      url = "github:obeli-sk/obelisknet-local";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-utils.follows = "flake-utils";
        obelisk.follows = "obelisk";
      };
    };
  };
  outputs = { self, nixpkgs, flake-utils, obelisk, obelisknet-local }:
    flake-utils.lib.eachDefaultSystem
      (system:
        let
          pkgs = import nixpkgs { inherit system; };
          commonDeps = with pkgs; [
            just
            jq
            nodejs # unit tests (node --test)
            gh # scripts/sync-branch-protection.sh
            yq-go # scripts/sync-branch-protection.sh
          ];
        in
        {
          # No-Obelisk shell for CI unit tests only.
          devShells.noObelisk = pkgs.mkShell {
            nativeBuildInputs = commonDeps;
          };
          devShells.default = pkgs.mkShell {
            nativeBuildInputs = commonDeps
              ++ [ obelisk.packages.${system}.default pkgs.curl ]
              # obelisknet-local builds for x86_64 and aarch64 Linux and aarch64 macOS.
              ++ pkgs.lib.optional (obelisknet-local.packages ? ${system})
                obelisknet-local.packages.${system}.default;
          };
        }
      );
}
