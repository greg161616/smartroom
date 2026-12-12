import React from 'react';
import {ScrollView, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useAuth} from '../contexts/AppContext';
import {useTheme, Card, Skeleton, cardShadowStyle, cardSurfaceStyle, styles} from './ui';

const home = StyleSheet.create({
  header: {width: '100%', maxWidth: 600, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, paddingTop: 8, gap: 12},
  dashboard: {gap: 10, width: '100%', maxWidth: 564, alignSelf: 'center'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 16},
  grid: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  relayRow: {flexDirection: 'row', alignItems: 'stretch', gap: 8},
  relayList: {flex: 1, gap: 8},
  relaySkeletonCard: {paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', gap: 10},
  allRelaySkeletonCard: {flex: 1, alignSelf: 'stretch', paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', gap: 12},
  tile: {flexBasis: '46%', flexGrow: 1, minHeight: 80, padding: 12, gap: 5, borderRadius: 14},
  section: {gap: 8},
  grow: {flex: 1, minWidth: 0, gap: 3},
});

export function HomeDashboardSkeleton() {
  const t = useTheme();
  const {clockMode} = useAuth();
  const card = {...cardSurfaceStyle(t), ...cardShadowStyle(t)};
  const tileSkeletons = Array.from({length: 6}, (_, index) => (
    <View key={index} style={[home.tile, card]}>
      <Skeleton width={19} height={19} radius={6}/>
      <Skeleton width="66%" height={15}/>
      <Skeleton width="48%" height={12}/>
    </View>
  ));

  return (
    <View style={home.dashboard} accessibilityLabel="Loading home dashboard">
      <Card>
        <View style={{gap: 14}}>
          <View style={{alignItems: 'center', gap: 4}}>
            <Skeleton width={118} height={12}/>
            <Skeleton width={142} height={15}/>
          </View>
          {clockMode === 'digital' ? (
            <View style={{minHeight: 142, alignItems: 'center', justifyContent: 'center', gap: 4}}>
              <Skeleton width={208} height={68} radius={10}/>
              <Skeleton width={92} height={13}/>
            </View>
          ) : (
            <View style={{alignItems: 'center', justifyContent: 'center', paddingVertical: 4}}>
              <Skeleton width={220} height={220} radius={110}/>
            </View>
          )}
        </View>
      </Card>

      <View style={[home.row, card]}>
        <Skeleton width={21} height={21} radius={11}/>
        <View style={home.grow}>
          <Skeleton width="46%" height={15}/>
          <Skeleton width="34%" height={12}/>
        </View>
        <Skeleton width={64} height={24} radius={12}/>
      </View>

      <View style={home.relayRow}>
        <View style={home.relayList}>
          {[0, 1].map(key => (
            <View key={key} style={[home.relaySkeletonCard, card]}>
              <Skeleton width="72%" height={15}/>
              <Skeleton width={68} height={68} radius={34}/>
            </View>
          ))}
        </View>
        <View style={[home.allRelaySkeletonCard, card]}>
          <Skeleton width={92} height={164} radius={46}/>
          <Skeleton width={42} height={14}/>
        </View>
      </View>

      <View style={home.section}>
        <Skeleton width={72} height={12}/>
        <View style={home.grid}>{tileSkeletons}</View>
      </View>

      <View style={[home.row, card]}>
        <Skeleton width={20} height={20} radius={6}/>
        <View style={home.grow}>
          <Skeleton width={104} height={15}/>
          <Skeleton width="78%" height={12}/>
        </View>
        <Skeleton width={64} height={14}/>
      </View>

      <View style={[home.row, card]}>
        <Skeleton width={19} height={19} radius={6}/>
        <View style={home.grow}>
          <Skeleton width={126} height={15}/>
          <Skeleton width="72%" height={12}/>
        </View>
      </View>
    </View>
  );
}

export function HomeStartupSkeleton() {
  const t = useTheme();
  const {background} = useAuth();
  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      style={{flex: 1, backgroundColor: background?.kind === 'image' ? 'transparent' : t.bg}}
    >
      <View style={home.header} accessibilityLabel="Loading home">
        <View style={{flex: 1, gap: 8}}>
          <Skeleton width="54%" height={24}/>
          <Skeleton width="36%" height={12}/>
        </View>
        <Skeleton width={44} height={44} radius={22}/>
      </View>
      <ScrollView contentContainerStyle={[styles.content, {paddingBottom: 108}]}>
        <HomeDashboardSkeleton/>
      </ScrollView>
    </SafeAreaView>
  );
}
