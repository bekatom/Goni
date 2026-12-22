import Constants from "expo-constants";
import { getRandomBytes, randomUUID } from "expo-crypto";
import { launchImageLibraryAsync } from "expo-image-picker";
import * as Store from "expo-secure-store";
import { fromHex, toHex } from "@/lib/bytes";
import { jpegName, type Photo } from "@/lib/files";
import type { MacAddress } from "@/lib/pairing";

/** My Mac as kept on this phone. */
export type SavedMac = MacAddress & { name: string };

/** Readable only while the phone is unlocked; never in a backup or on another device. */
const HERE_ONLY = { keychainAccessible: Store.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const KEY = "phone-key";
const MAC = "mac";

export const random = (length: number) => getRandomBytes(length);
export const newId = () => randomUUID();
export const phoneName = () => Constants.deviceName ?? "Phone";

/** This phone's private key, made for the Mac it is paired with. */
export async function loadPairing(): Promise<{ mac: SavedMac; key: Uint8Array; me: string } | null> {
  const [saved, secret] = await Promise.all([Store.getItemAsync(MAC), Store.getItemAsync(KEY)]);
  if (!saved || !secret) return null;
  const mac = JSON.parse(saved) as { hosts: string[]; port: number; key: string; name: string; me: string };
  const [macKey, key] = [fromHex(mac.key, 32), fromHex(secret, 32)];
  if (!macKey || !key) return null;
  return { mac: { hosts: mac.hosts, port: mac.port, key: macKey, name: mac.name }, key, me: mac.me };
}

export async function savePairing(mac: SavedMac, key: Uint8Array, me: string) {
  await Store.setItemAsync(KEY, toHex(key), HERE_ONLY);
  await Store.setItemAsync(MAC, JSON.stringify({ ...mac, key: toHex(mac.key), me }), HERE_ONLY);
}

const CLOSED = "closed-sections";

/** The sections I closed on the home screen. */
export const loadClosed = async () => ((await Store.getItemAsync(CLOSED)) ?? "").split(",").filter(Boolean);
export const saveClosed = (sections: string[]) => Store.setItemAsync(CLOSED, sections.join(","), HERE_ONLY);

export async function forgetPairing() {
  await Store.deleteItemAsync(MAC);
  await Store.deleteItemAsync(KEY);
}

/**
 * Photos I choose; Goni sees no others. They are made into new JPEGs, which leaves out where they were taken
 * and keeps them small enough for agents to look at.
 */
export async function pickPhotos(most: number): Promise<Photo[]> {
  const { assets } = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: most,
    orderedSelection: true,
    base64: true,
    exif: false,
    quality: 0.5,
  });
  return (assets ?? []).flatMap(({ base64, fileName }) =>
    base64 ? [{ id: newId(), name: jpegName(fileName), data: base64 }] : [],
  );
}
