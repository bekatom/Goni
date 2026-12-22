import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { ActivityIndicator, Linking, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button, Empty, Label } from "@/components/ui";
import { useColors } from "@/lib/theme";
import { phoneName } from "@/state/device";
import { useGoni } from "@/state/goni";

/** The first screen: scan the code my Mac shows. */
export default function Pair() {
  const colors = useColors();
  const [permission, ask] = useCameraPermissions();
  const [step, setStep] = useState<"start" | "scan" | "wait">("start");
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(phoneName);
  const busy = useRef(false);

  async function use(code: string) {
    // The camera reports the same code many times a second.
    if (busy.current) return;
    busy.current = true;
    setStep("wait");
    setError(null);
    try {
      await useGoni.getState().pair(code, name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep("start");
    } finally {
      busy.current = false;
    }
  }

  async function scan() {
    setError(null);
    if (permission?.granted || (await ask()).granted) setStep("scan");
    else setError("Goni needs the camera to scan the code. Allow it in the phone's Settings.");
  }

  if (step === "wait") {
    return (
      <Empty title="Now look at your Mac">
        <Label muted style={{ textAlign: "center" }}>
          Goni asks there whether to add this phone.
        </Label>
        <ActivityIndicator style={{ marginTop: 12 }} />
      </Empty>
    );
  }
  if (step === "scan") {
    return (
      <View style={{ flex: 1, backgroundColor: "black" }}>
        <CameraView
          style={{ flex: 1 }}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={({ data }) => void use(data)}
        />
        <SafeAreaView edges={["bottom"]} style={{ padding: 20, gap: 16 }}>
          <Label color="white" style={{ textAlign: "center" }}>
            Point the camera at the code on your Mac
          </Label>
          <Button quiet title="Cancel" onPress={() => setStep("start")} />
        </SafeAreaView>
      </View>
    );
  }
  const blocked = permission && !permission.granted && !permission.canAskAgain;
  return (
    <SafeAreaView style={{ flex: 1 }}>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, padding: 24, justifyContent: "center", gap: 14 }}
      >
        <Label size={30} bold accessibilityRole="header">
          Goni
        </Label>
        <Label muted>Talk to the agents on your Mac from this phone.</Label>
        <Label style={{ marginTop: 12 }}>1. Open Goni on your Mac.</Label>
        <Label>2. Go to Settings → Phones and turn it on.</Label>
        <Label>3. Choose Add phone, and scan the code.</Label>
        <Label size={13} muted style={{ marginTop: 12 }}>
          This phone's name, as your Mac shows it
        </Label>
        <TextInput
          accessibilityLabel="This phone's name"
          value={name}
          onChangeText={setName}
          maxLength={60}
          autoCorrect={false}
          style={{
            fontSize: 16,
            padding: 14,
            borderRadius: 12,
            color: colors.foreground,
            backgroundColor: colors.muted,
          }}
        />
        {error && (
          <Label color={colors.destructive} accessibilityRole="alert">
            {error}
          </Label>
        )}
        <Button title="Scan the code" onPress={() => void scan()} />
        {/* The simulator has no camera. Links are not read: one could pair my phone with a stranger's Mac. */}
        {__DEV__ && (
          <TextInput
            accessibilityLabel="Code as text"
            placeholder="Development only: the code as text"
            keyboardType="url"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect={false}
            onSubmitEditing={(e) => void use(e.nativeEvent.text)}
          />
        )}
        {blocked && <Button quiet title="Open Settings" onPress={() => void Linking.openSettings()} />}
      </ScrollView>
    </SafeAreaView>
  );
}
