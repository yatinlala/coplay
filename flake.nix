{
  description = "Tools to build and test Coplay";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      each = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in {
      devShells = each (pkgs: {
        default = pkgs.mkShellNoCC {
          packages = with pkgs; [
            nodejs_26
            chromium
            ffmpeg-headless # Creates the videos of the browser tests.
            openssl
            gitMinimal
            # tests/network/lab.sh
            coturn
            iproute2
            nftables
            procps
            util-linux
            # npm run live and tests/live
            libvirt
            openssh
            python3
            imagemagick
          ];
          # The tests use this browser instead of the one that Playwright downloads.
          CHROMIUM = "${pkgs.chromium}/bin/chromium";
          PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
        };
      });
    };
}
