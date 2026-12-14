import {Box, Image, Text} from '@expo/ui/jetpack-compose';
import {align, background, clip, fillMaxSize, openURL, paddingAll, Shapes} from '@expo/ui/jetpack-compose/modifiers';
import {createWidget} from 'expo-widgets';
import type {MomentsWidgetProps} from './momentsWidgetTypes';
import {EMPTY_MOMENTS_WIDGET} from './momentsWidgetTypes';

const MomentsWidgetLayout = (props: MomentsWidgetProps) => {
  'widget';
  const moment = props.moments[0];
  return (
    <Box modifiers={[
      fillMaxSize(),
      clip(Shapes.RoundedCorner(22)),
      background('#000000'),
      openURL(props.deepLink),
    ]}>
      {moment ? (
        <>
          <Image
            source={{uri: moment.thumbnailUri}}
            contentScale="fit"
            contentDescription={`Latest Moment by ${moment.posterName}`}
            modifiers={[fillMaxSize()]}
          />
          {moment.posterName ? (
            <Text
              color="#FFFFFF"
              maxLines={1}
              overflow="ellipsis"
              style={{fontSize: 12, fontWeight: 'bold'}}
              modifiers={[align('topStart'), background('#000000AA'), paddingAll(8)]}
            >
              {moment.posterName}
            </Text>
          ) : null}
        </>
      ) : null}
    </Box>
  );
};

export default createWidget<MomentsWidgetProps>(
  'MomentsWidget',
  MomentsWidgetLayout,
  EMPTY_MOMENTS_WIDGET,
);
