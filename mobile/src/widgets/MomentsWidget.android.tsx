import {Box, Image} from '@expo/ui/jetpack-compose';
import {background, fillMaxSize, openURL} from '@expo/ui/jetpack-compose/modifiers';
import {createWidget} from 'expo-widgets';
import type {MomentsWidgetProps} from './momentsWidgetTypes';
import {EMPTY_MOMENTS_WIDGET} from './momentsWidgetTypes';

const MomentsWidgetLayout = (props: MomentsWidgetProps) => {
  'widget';
  const moment = props.moments[0];
  return (
    <Box modifiers={[fillMaxSize(), background('#000000'), openURL(props.deepLink)]}>
      {moment ? (
        <Image
          source={{uri: moment.thumbnailUri}}
          contentScale="fit"
          contentDescription="Latest Moment photo"
          modifiers={[fillMaxSize()]}
        />
      ) : null}
    </Box>
  );
};

export default createWidget<MomentsWidgetProps>(
  'MomentsWidget',
  MomentsWidgetLayout,
  EMPTY_MOMENTS_WIDGET,
);
