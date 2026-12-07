/**
 * Tests make no sound (`BEACON_SILENT=1`, set by every test script): nothing beeps, playback is silence on the real
 * device, and the Mac's volume, mute and output device are left alone.
 */
export const silent = (): boolean => process.env.BEACON_SILENT === "1";
