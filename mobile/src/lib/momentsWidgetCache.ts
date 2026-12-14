import * as FileSystem from 'expo-file-system/legacy';
import {requireOptionalNativeModule} from 'expo';
import {momentsApi} from './momentsApi';
import {supabase} from './supabase';
import {EMPTY_MOMENTS_WIDGET, type MomentsWidgetMoment, type MomentsWidgetProps} from '../widgets/momentsWidgetTypes';

const CACHE_PREFIX = 'smartroom-moments-widget-';
const expoWidgetsModule = requireOptionalNativeModule<{widgetsDirectory?: string}>('ExpoWidgets');

type MomentWidgetRecord = {
  id: string;
  posted_by: string | null;
  object_key: string;
  caption: string;
  captured_at: string;
};

type MomentViewUrls = {
  urls: Record<string, {url: string; expiresAt: number}>;
};

function requireWidgetsDirectory() {
  const widgetsDirectory = expoWidgetsModule?.widgetsDirectory;
  if (!widgetsDirectory) throw new Error('The shared Moments widget storage is unavailable.');
  return widgetsDirectory.replace(/\/+$/, '');
}

async function ensureWidgetsDirectory(directory: string) {
  const info = await FileSystem.getInfoAsync(directory);
  if (!info.exists) await FileSystem.makeDirectoryAsync(directory, {intermediates: true});
}

function imageUri(directory: string, record: MomentWidgetRecord) {
  if (!/^[\da-f-]{36}$/i.test(record.id)) throw new Error('A Moment returned an invalid ID.');
  const extension = record.object_key.split('.').pop()?.toLowerCase();
  if (!extension || !['jpg', 'jpeg', 'png', 'webp'].includes(extension)) {
    throw new Error('A Moment has an unsupported thumbnail file type.');
  }
  return `${directory}/${CACHE_PREFIX}${record.id}.${extension}`;
}

async function removeWidgetImages(keep: ReadonlySet<string> = new Set()) {
  const directory = requireWidgetsDirectory();
  await ensureWidgetsDirectory(directory);
  const names = await FileSystem.readDirectoryAsync(directory);
  for (const name of names) {
    if (name.startsWith(CACHE_PREFIX) && !keep.has(name)) {
      await FileSystem.deleteAsync(`${directory}/${name}`, {idempotent: true});
    }
  }
}

export async function clearMomentsWidgetCache(widget: {updateSnapshot: (props: MomentsWidgetProps) => void}) {
  widget.updateSnapshot(EMPTY_MOMENTS_WIDGET);
  await removeWidgetImages();
}

export async function fetchLatestMomentsWidgetProps(
  ownerId: string,
  isCurrent: () => boolean,
): Promise<MomentsWidgetProps | null> {
  const directory = requireWidgetsDirectory();
  await ensureWidgetsDirectory(directory);
  const {data, error} = await supabase.from('moments')
    .select('id,posted_by,object_key,caption,captured_at')
    .eq('user_id', ownerId)
    .order('captured_at', {ascending: false})
    .limit(2);
  if (error) throw error;
  if (!isCurrent()) return null;

  const records = (data ?? []) as MomentWidgetRecord[];
  const posterIds = [...new Set(records
    .map(record => record.posted_by)
    .filter((memberId): memberId is string => Boolean(memberId)))];
  const {data: memberNames, error: memberError} = posterIds.length
    ? await supabase.rpc('list_moment_member_names', {
      p_owner_id: ownerId,
      p_member_ids: posterIds,
    })
    : {data: [], error: null};
  if (memberError) throw memberError;
  if (!isCurrent()) return null;
  const posterNames = new Map<string, string>(
    (memberNames ?? []).map((member: {member_id: string; display_name: string}): [string, string] => [
      member.member_id,
      member.display_name,
    ]),
  );
  const paths = records.map(record => imageUri(directory, record));
  const missingRecords: MomentWidgetRecord[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const info = await FileSystem.getInfoAsync(paths[index]);
    if (!info.exists || !info.size) missingRecords.push(records[index]);
  }
  if (!isCurrent()) return null;

  if (missingRecords.length) {
    const signed = await momentsApi<MomentViewUrls>('/api/moments/view-urls', {
      ownerId,
      objectKeys: missingRecords.map(record => record.object_key),
    });
    if (!isCurrent()) return null;
    for (const record of missingRecords) {
      const url = signed.urls[record.object_key]?.url;
      if (!url) throw new Error('The server did not return a thumbnail URL for a Moment.');
      const destination = imageUri(directory, record);
      const result = await FileSystem.downloadAsync(url, destination);
      if (result.status < 200 || result.status >= 300) {
        await FileSystem.deleteAsync(destination, {idempotent: true});
        throw new Error(`Could not cache a Moment thumbnail (${result.status}).`);
      }
      const info = await FileSystem.getInfoAsync(destination);
      if (!info.exists || !info.size) {
        await FileSystem.deleteAsync(destination, {idempotent: true});
        throw new Error('The cached Moment thumbnail could not be verified.');
      }
      if (!isCurrent()) {
        await FileSystem.deleteAsync(destination, {idempotent: true});
        return null;
      }
    }
  }

  const moments: MomentsWidgetMoment[] = records.map((record, index) => ({
    id: record.id,
    thumbnailUri: paths[index],
    posterName: posterNames.get(record.posted_by ?? '') ?? 'Former member',
    caption: record.caption.trim(),
    capturedLabel: new Date(record.captured_at).toLocaleDateString(),
  }));
  return {...EMPTY_MOMENTS_WIDGET, moments};
}

export async function pruneMomentsWidgetCache(
  momentProps: MomentsWidgetProps,
  isCurrent: () => boolean = () => true,
) {
  const keep = new Set(momentProps.moments.map(moment => moment.thumbnailUri.split('/').pop() ?? ''));
  const directory = requireWidgetsDirectory();
  await ensureWidgetsDirectory(directory);
  const names = await FileSystem.readDirectoryAsync(directory);
  for (const name of names) {
    if (!isCurrent()) return;
    if (name.startsWith(CACHE_PREFIX) && !keep.has(name)) {
      await FileSystem.deleteAsync(`${directory}/${name}`, {idempotent: true});
    }
  }
}

export function sameMomentsWidgetProps(
  left: MomentsWidgetProps | null,
  right: MomentsWidgetProps,
) {
  return left !== null && JSON.stringify(left) === JSON.stringify(right);
}
