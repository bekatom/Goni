import { Image } from "react-native";
import { WebView } from "react-native-webview";
import { mayOpen, NO_CALLS, websitePage } from "@/lib/sandbox";
import { useColors, useDark } from "@/lib/theme";

const drawing = Image.resolveAssetSource(require("../../assets/diagram.html"))?.uri ?? "about:blank";

type Props = {
  source: { html: string } | { uri: string };
  /** Runs in the page once it is there. */
  then?: string;
};

/**
 * A web page that agents wrote: no network, no other pages, nothing kept, and no way to talk to Goni
 * (`onMessage` stays unset, so there is no bridge).
 */
function Sandbox({ source, then }: Props) {
  const colors = useColors();
  const start = "uri" in source ? source.uri : null;
  return (
    <WebView
      source={source}
      // The package opens any address outside this list in Safari by itself; I decide below instead.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={({ url }) => mayOpen(url, start)}
      // `injectedJavaScript` would only run with a bridge, so this one also waits for the page.
      injectedJavaScriptBeforeContentLoaded={
        then ? `${NO_CALLS}\naddEventListener("DOMContentLoaded", () => { ${then} });\ntrue;` : NO_CALLS
      }
      injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
      incognito
      allowFileAccess={false}
      allowsLinkPreview={false}
      dataDetectorTypes="none"
      geolocationEnabled={false}
      mediaCapturePermissionGrantType="deny"
      onFileDownload={() => {}}
      setSupportMultipleWindows={false}
      sharedCookiesEnabled={false}
      style={{ flex: 1, backgroundColor: colors.background }}
    />
  );
}

export const Website = ({ html }: { html: string }) => <Sandbox source={{ html: websitePage(html) }} />;

export function Diagram({ source }: { source: string }) {
  const dark = useDark();
  return (
    <Sandbox key={`${dark}`} source={{ uri: drawing }} then={`draw(${JSON.stringify(source)}, ${dark});`} />
  );
}
