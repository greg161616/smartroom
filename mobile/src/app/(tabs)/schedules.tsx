import {Redirect, useLocalSearchParams} from 'expo-router';

export default function SchedulesRedirect() {
  const {preset, seed} = useLocalSearchParams<{preset?: string; seed?: string}>();
  return <Redirect href={{
    pathname: '/calendar',
    params: {section: 'automation', ...(preset ? {preset} : {}), ...(seed ? {seed} : {})},
  }} />;
}
