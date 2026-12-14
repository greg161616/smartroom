import {Image, ZStack} from '@expo/ui/swift-ui';
import {aspectRatio, containerBackground, containerRelativeFrame, resizable, widgetURL} from '@expo/ui/swift-ui/modifiers';
import {PlatformColor} from 'react-native';
import {createWidget} from 'expo-widgets';
import type {MomentsWidgetProps} from './momentsWidgetTypes';
import {EMPTY_MOMENTS_WIDGET} from './momentsWidgetTypes';

const MomentsWidgetLayout = (props: MomentsWidgetProps) => {
  'widget';
  const moment = props.moments[0];
  return (
    <ZStack
      modifiers={[
        containerBackground(PlatformColor('black'), 'widget'),
        containerRelativeFrame({axes: 'both'}),
        widgetURL(props.deepLink),
      ]}
    >
      {moment ? (
        <Image
          uiImage={moment.thumbnailUri}
          modifiers={[
            resizable(),
            aspectRatio({contentMode: 'fit'}),
            containerRelativeFrame({axes: 'both'}),
          ]}
        />
      ) : null}
    </ZStack>
  );
};

export default createWidget<MomentsWidgetProps>(
  'MomentsWidget',
  MomentsWidgetLayout,
  EMPTY_MOMENTS_WIDGET,
);
