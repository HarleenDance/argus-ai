from routes import get_orders


def test_average_empty():
    assert get_orders([]) == 0
