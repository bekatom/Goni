import { Image } from "react-native";
import { useColors } from "@/lib/theme";

/** Made by scripts/icons.mjs. */
const icons = {
  "arrow-up": require("../../assets/icons/arrow-up.png"),
  "at-sign": require("../../assets/icons/at-sign.png"),
  bell: require("../../assets/icons/bell.png"),
  "bell-on": require("../../assets/icons/bell-on.png"),
  "chevron-down": require("../../assets/icons/chevron-down.png"),
  "chevron-right": require("../../assets/icons/chevron-right.png"),
  "chevron-up": require("../../assets/icons/chevron-up.png"),
  ellipsis: require("../../assets/icons/ellipsis.png"),
  hash: require("../../assets/icons/hash.png"),
  house: require("../../assets/icons/house.png"),
  "house-on": require("../../assets/icons/house-on.png"),
  laptop: require("../../assets/icons/laptop.png"),
  loader: require("../../assets/icons/loader.png"),
  "messages-square": require("../../assets/icons/messages-square.png"),
  "messages-square-on": require("../../assets/icons/messages-square-on.png"),
  plus: require("../../assets/icons/plus.png"),
  search: require("../../assets/icons/search.png"),
  shield: require("../../assets/icons/shield.png"),
  "square-pen": require("../../assets/icons/square-pen.png"),
  unplug: require("../../assets/icons/unplug.png"),
  x: require("../../assets/icons/x.png"),
};

export type IconName = keyof typeof icons;

/** Only a picture: what it means is said by what holds it. */
export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
  const colors = useColors();
  return (
    <Image
      accessible={false}
      source={icons[name]}
      style={{ width: size, height: size, tintColor: color ?? colors.foreground }}
    />
  );
}
